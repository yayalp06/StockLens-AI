// Dashboard, score display, API requests, and filing explanations.
'use strict';
// Saved data and dashboard state
const data = [...market.companies];
const offline = !/^https?:$/.test(location.protocol);
document.getElementById('dataMode').textContent =
    offline ? 'Offline mode · saved data' : 'Provider lookup · daily closes';
const pct = new Intl.NumberFormat('en-US', {maximumFractionDigits: 2, minimumFractionDigits: 2});
const dollars =
    new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 2});
const safe = value =>
    String(value ?? '')
        .replace(
            /[&<>"']/g,
            c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const link = (url, label) => {
  if (!url) return '';
  const parsed = new URL(url);
  return ['www.sec.gov', 'data.sec.gov', 'www.nasdaq.com', 'finance.yahoo.com'].includes(
             parsed.hostname) &&
          parsed.protocol === 'https:' ?
      `<a href="${safe(parsed.href)}" target="_blank" rel="noopener noreferrer">${label}</a>` :
      ''
};
const quoteText = c => c.currency && c.currency !== 'USD' ?
    pct.format(c.close) + ' ' + safe(c.currency) :
    dollars.format(c.close);
const billions = value => '$' + pct.format(value / 1e9) + 'B';
const metricNames = [
  'Revenue growth', 'Operating margin', 'Debt / assets', 'Trailing P/E', 'Annualized volatility'
];
// Metric order matches the comparison table and backend/scoring.py.
const weights = {
  Balanced: [20, 20, 20, 20, 20],
  Conservative: [10, 20, 30, 15, 25],
  Growth: [35, 20, 10, 20, 15]
};
const bands = [
  x => x < 0 ? 0 :
      x < 10 ? 50 :
               100,
  x => x < 5 ? 0 :
      x < 15 ? 50 :
               100,
  x => x > 60 ? 0 :
      x >= 30 ? 50 :
                100,
  x => x > 35 ? 0 :
      x > 20  ? 50 :
                100,
  x => x > 40 ? 0 :
      x >= 20 ? 50 :
                100
];
const issues = {
  stale: 'Price is more than three trading sessions old.',
  missing: 'Operating margin is missing.',
  eps: 'Trailing earnings are nonpositive, so P/E is unavailable.',
  period: 'The reporting periods do not align.'
};
const $ = id => document.getElementById(id);
const defaultAnswer = 'Choose a sample question or type your own.';
let selected, owned, current;
let scoringRequest;
let backendScores;
// Offline scoring and fallback when the local API cannot be reached.
function assess(metrics, profile, isOwned, issue) {
  const points = metrics.map(
      (value, i) => Number.isFinite(value) && (i !== 3 || value > 0) ? bands[i](value) : null);
  if (issue || points.includes(null))
    return {points, score: null, label: 'Insufficient information'};
  const score = points.reduce((sum, point, i) => sum + point * weights[profile][i], 0) / 100;
  return {
    points,
    score,
    label: score >= 75 ? 'Buy candidate' :
        score >= 45    ? (isOwned ? 'Hold' : 'Watch') :
                         (isOwned ? 'Consider Selling' : 'Avoid under these criteria')
  };
}
function valueText(value, i) {
  return value === null ? '—' : pct.format(value) + (i === 3 ? '×' : '%')
}
// Apply the scenario to the focused company only.
function snapshot(company) {
  const id = company.symbol;
  const scenario = id === current ? $('scenario').value : 'ready';
  const metrics = company.metrics.slice();
  if (scenario === 'missing') metrics[1] = null;
  if (scenario === 'eps') metrics[3] = null;
  const issue = issues[scenario] || company.issue || null;
  return {...company, id, metrics, issue, owned: owned.has(id)};
}

// Key responses to the exact inputs so fast changes cannot display old scores.
function scoreCompanies(list, profile) {
  const inputs = list.map(({metrics, issue, owned}) => ({metrics, issue, owned}));
  const body = JSON.stringify({profile, companies: inputs});
  if (!offline && inputs.length && scoringRequest?.body !== body) {
    scoringRequest?.controller.abort();
    const controller = new AbortController();
    scoringRequest = {body, controller};
    backendScores = undefined;
    fetch('/api/score', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)])
    })
        .then(response => {
          if (!response.ok) throw new Error('Backend scoring unavailable.');
          return response.json();
        })
        .then(result => {
          if (scoringRequest?.controller !== controller) return;
          backendScores = result.scores;
          render();
        })
        .catch(() => {
          if (scoringRequest?.controller === controller) {
            backendScores = null;
            render();
          }
        });
  }
  return list.map((company, index) => ({
                    ...company,
                    ...(backendScores?.[index] ??
                        assess(company.metrics, profile, company.owned, company.issue))
                  }));
}
// Dashboard rendering
function render() {
  $('companies').innerHTML =
      data.map(
              ({symbol: id}) => `<label><input type="checkbox" data-company="${id}" ${
                  selected.has(id)        ? 'checked' :
                      selected.size === 3 ? 'disabled' :
                                            ''}> ${id}</label>`)
          .join('');
  const list = scoreCompanies(
      data.filter(({symbol: id}) => selected.has(id)).map(snapshot), $('profile').value);
  $('rows').innerHTML =
      list.map(
              c => `<tr><td><button data-focus="${c.id}" aria-pressed="${current === c.id}">${
                  c.id}</button></td><td><input type="checkbox" data-owned="${
                  c.id}" aria-label="I own ${safe(c.name)}" ${
                  owned.has(c.id) ? 'checked' : ''}></td><td>${
                  quoteText(c)}<br><span class="small">${safe(c.priceDate)}</span></td>${
                  c.metrics.map((v, i) => `<td>${valueText(v, i)}</td>`)
                      .join('')}<td class="score ${c.score >= 75 ? 'mint' : ''}">${
                  c.score ??
                  '—'}</td><td class="${c.score === null ? 'warn' : ''}">${c.label}</td></tr>`)
          .join('');
  if (!list.length)
    $('rows').innerHTML = '<tr><td colspan="10">Select a company to begin.</td></tr>';
  $('status').textContent = list.length + ' of 3 selected' +
      ($('scenario').value === 'ready' ? ' · Daily closing prices' :
                                         ' · Scenario applies to selected stock');
  const company = list.find(c => c.id === current);
  $('scoreTitle').textContent = company ? `Score breakdown · ${company.name}` : 'Score breakdown';
  $('evidenceTitle').textContent =
      company ? `Filing evidence · ${company.name}` : 'Filing evidence';
  $('filing').hidden = !company?.risk?.summary;
  $('ask').hidden = $('risk').hidden = $('target').hidden = !company;
  chart(list);
  forecasts(list);
  $('evidenceMeta').textContent = company?.risk?.summary ?
      `Risk source · ${company.risk.section} · Summary of original SEC filing` :
      company ?
      'Open the SEC filing where available. Curated risk answers are available for the five starter companies.' :
      'Select a company to open its source.';
  $('passage').textContent = company?.risk?.summary ?? '';
  $('sourceLinks').innerHTML = company ?
      [
        link(company.risk?.url, 'Open SEC risk filing'), link(company.filing, 'Financial filing'),
        link(company.nasdaq, 'Nasdaq close'), link(company.market, 'Market history')
      ].filter(Boolean)
          .join(' · ') :
      '';
  $('inputs').hidden = !company?.period;
  if (company?.period) {
    const debt = company.debt.reduce((sum, item) => sum + item.value, 0);
    $('inputDetails').innerHTML = `<p>Financial period ended ${company.period}, filed ${
        company.filed}. SEC accession ${company.accession}.</p><ul><li>TTM revenue ${
        billions(company.revenue)} vs. ${
        billions(company.priorRevenue)} in the prior TTM.</li><li>TTM operating income ${
        billions(company.operatingIncome)}.</li><li>Funded debt ${
        company.debt.length ? billions(debt) : 'unavailable'} / assets ${
        billions(company.assets.value)}. Leases excluded.</li><li>Close ${
        dollars.format(company.close)} / approximate TTM diluted EPS ${
        dollars.format(company.eps)}.</li><li>${company.returnCount} adjusted daily returns since ${
        company
            .seriesStart}, annualized with √252.</li></ul><p>TTM uses last fiscal year + current YTD − prior YTD. The EPS bridge approximates TTM EPS because diluted share counts vary by period.</p><p><a href="${
        company
            .companyFacts}" target="_blank" rel="noopener noreferrer">SEC Company Facts</a> · <a href="${
        company
            .market}" target="_blank" rel="noopener noreferrer">Yahoo Finance adjusted history</a></p>`;
  }
  if (!company) {
    $('breakdown').textContent = 'Select a company to see its score.';
    return
  }
  const w = weights[$('profile').value];
  const scoreSource = offline ? 'Offline scoring' :
      backendScores           ? 'Python backend scoring' :
      backendScores === null  ? 'Local scoring fallback' :
                                'Checking score with Python backend…';
  const rationale = fundamentalsReason(company, $('profile').value);
  $('breakdown').innerHTML = `<p>${
      safe(
          company.issue ??
          `${$('profile').value} profile · ${company.score}/100 · ${
              company.label}`)}</p><p class="small">${scoreSource}</p><p>${safe(rationale)}</p>
 <div class="scroll"><table><thead><tr><th>Metric</th><th>Value</th><th>Points</th><th>Weight</th><th>Contribution</th></tr></thead>
 <tbody>${
      metricNames
          .map(
              (name, i) => `<tr><td>${name}</td><td>${valueText(company.metrics[i], i)}</td><td>${
                  company.points[i] ?? '—'}</td><td>${w[i]}%</td><td>${
                  company.score === null ? '—' : company.points[i] * w[i] / 100}</td></tr>`)
          .join('')}</tbody></table></div>`;
}
function clearEvidence() {
  $('filing').open = false;
  $('question').value = '';
  $('answer').textContent = defaultAnswer;
}
function changeFocus(id) {
  if (current !== id) {
    current = id;
    $('inputs').open = false;
    clearEvidence()
  }
}
function reset() {
  data.splice(0, data.length, ...market.companies);
  $('ticker').value = '';
  $('lookupStatus').textContent = offline ?
      'Offline snapshot. Start the local service to look up additional tickers.' :
      'Start with the verified snapshot or look up a ticker.';
  selected = new Set(['MSFT', 'ADBE', 'CRM']);
  owned = new Set(['CRM']);
  current = 'CRM';
  $('inputs').open = false;
  $('rubric').open = false;
  $('profile').value = 'Balanced';
  $('scenario').value = 'ready';
  clearEvidence();
  render()
}
// Optional live quotes
let quoteBook = {};
let quoteRequestPending = false;

function formatQuote(quote) {
  const stamp = new Date(quote.t);
  if (!Number.isFinite(stamp.getTime())) return 'Quote timestamp unavailable.';
  const age = Math.max(0, Math.floor((Date.now() - stamp.getTime()) / 60000));
  const bid = quote.bp > 0 ? dollars.format(quote.bp) : 'unavailable';
  const ask = quote.ap > 0 ? dollars.format(quote.ap) : 'unavailable';
  return `Bid ${bid}, ask ${ask} · ${stamp.toLocaleString('en-US', {
    timeZone: 'America/New_York'
  })} ET · ${age < 2 ? 'less than 2 min old' : age + ' min old'}`;
}

async function refreshQuotes() {
  if (offline || quoteRequestPending) return;
  const requested = [...selected].filter(id => /^[A-Z][A-Z0-9.]{0,9}$/.test(id));
  if (!requested.length) return;
  quoteRequestPending = true;
  $('refreshQuotes').disabled = true;
  try {
    const response = await fetch(
        '/api/quotes?symbols=' + encodeURIComponent(requested.join(',')),
        {signal: AbortSignal.timeout(9500)});
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error);
    quoteBook = Object.fromEntries(
        Object.entries(payload.quotes).map(([ticker,
                                             quote]) => [ticker, {...quote, feed: payload.feed}]));
    $('quoteStatus').textContent =
        'Alpaca ' + payload.feed + ' · latest reported bid and ask · refreshes every 15 seconds';
  } catch (error) {
    quoteBook = {};
    $('quoteStatus').textContent = error.message;
  } finally {
    $('quoteList').replaceChildren(...[...selected].map(ticker => {
      const item = document.createElement('li');
      item.textContent = ticker + ' · ' +
          (quoteBook[ticker] ? formatQuote(quoteBook[ticker]) : 'Quote unavailable');
      return item;
    }));
    quoteRequestPending = false;
    $('refreshQuotes').disabled = false;
  }
}

// Written explanations and filing evidence
function fundamentalsReason(company, profile) {
  if (company.score === null)
    return company.issue ||
        'Comparable inputs are missing, so the fundamentals screen withheld its score.';
  const weightsForProfile = weights[profile];
  const factors = company.points.map((points, i) => ({
                                       name: metricNames[i],
                                       value: valueText(company.metrics[i], i),
                                       earned: points * weightsForProfile[i] / 100,
                                       possible: weightsForProfile[i]
                                     }));
  const strongest = [...factors].sort((a, b) => b.earned - a.earned).slice(0, 2);
  const biggestDeduction =
      [...factors].sort((a, b) => (b.possible - b.earned) - (a.possible - a.earned))[0];
  const drivers =
      strongest.map(factor => `${factor.name} (${factor.value}) earned ${factor.earned} points`)
          .join('; ');
  const deduction = biggestDeduction.earned === biggestDeduction.possible ?
      '' :
      ` The largest deduction was ${biggestDeduction.name.toLowerCase()} (${
          biggestDeduction.value}), which earned ${biggestDeduction.earned} of ${
          biggestDeduction.possible} points.`;
  const band = company.score >= 75 ? 'meets the 75-point Buy candidate cutoff' :
      company.score >= 45 ? `falls in the middle band, which is labeled ${company.label} for ${
                                owned.has(company.id) ? 'a stock you own' :
                                                        'a stock you do not own'}` :
                            'falls below the 45-point middle band';
  return `${profile} score ${company.score}/100 ${band}. ${drivers}.${deduction}`;
}

function modelDrivers(model) {
  const names =
      ['5-session momentum', '20-session momentum', '60-session momentum', '20-session volatility'];
  const sorted = model.drivers.map((effect, i) => ({effect, name: names[i]}))
                     .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
  const describe = driver =>
      `${driver.name} pushed the estimate ${driver.effect > 0 ? 'up' : 'down'}`;
  const top = sorted.filter(driver => Math.abs(driver.effect) > 1e-9).slice(0, 2);
  return top.length ?
      ` Largest model influences relative to training averages: ${top.map(describe).join('; ')}.` :
      '';
}

function forecastReason(company, model, label) {
  if (!model)
    return 'A forecast requires recent, sufficient adjusted daily history and both up and down training outcomes.';
  const validation = `Historical checks: ${model.hits}/${model.tests} vs baseline ${
      model.baselineHits}/${model.tests}.`;
  if (label === 'Withheld')
    return `The model estimated ${exactPct(model.up)} upside. ${
        validation} A signal requires five checks and a strict win over baseline.${
        modelDrivers(model)}`;
  const prices = company.history.map(row => row[1]);
  const i = prices.length - 1;
  const momentum =
      [5, 20, 60].map(n => pct.format(100 * (prices[i] / prices[i - n] - 1)) + '%').join(', ');
  const band = {
    'Buy signal': 'at least 60%',
    'Hold signal': 'between 40% and 60%',
    'Sell signal': 'at most 40%'
  }[label];
  return `The ${exactPct(model.up)} upside estimate meets the ${band} rule. ${
      validation} Recent 5-, 20-, and 60-session returns: ${
      momentum}. The estimate is uncalibrated.${modelDrivers(model)}`;
}

function brokerAnswer(question, company) {
  const text = question.trim().toLowerCase();
  const named = data.find(c => question.toUpperCase().split(/[^A-Z0-9.^=-]+/).includes(c.symbol));
  const c = snapshot(named ?? company);
  if (/\b(quote|bid|ask|price|close)\b/.test(text) &&
      !/\b(target|forecast|predict|future)\b/.test(text)) {
    const quote = quoteBook[c.id];
    return `${c.id}: ${
        quote ? 'Alpaca ' + quote.feed + ' · ' + formatQuote(quote) :
                'No current quote available'}. Last displayed daily close: ${quoteText(c)} on ${
        c.priceDate}.`;
  }
  if (/\b(forecast|signal|buy|sell|hold|why|recommendation|predict)\b/.test(text)) {
    const row = Array.from($('forecasts').rows).find(row => row.cells[0]?.textContent === c.id);
    if (!row) return 'Add ' + c.id + ' to the comparison to review its signal.';
    const card = [...$('suggestionReasons').children].find(
        item => item.querySelector('h3')?.textContent.startsWith(c.id + ' ·'));
    return card ? [...card.children].map(item => item.textContent).join(' · ') :
                  'Select ' + c.id + ' to see its reasons.';
  }
  if (/\b(fundamentals|fundamental|margin|growth|debt|valuation|score|volatility)\b/.test(text)) {
    const metrics =
        metricNames.map((name, i) => name + ': ' + valueText(c.metrics[i], i)).join(' · ');
    return `${c.id} · ${metrics}. Financial period: ${c.period ?? 'unavailable'}. ${
        c.filing ? 'SEC filing: ' + c.filing : ''}`;
  }
  if (/\b(risk|risks|filing)\b/.test(text)) {
    return c.risk?.summary ? c.risk.summary + ' Source: ' + c.risk.url :
        c.filing           ? 'SEC filing: ' + c.filing :
                             'Filing evidence is unavailable for ' + c.id + '.';
  }
  return 'I can answer from dashboard data. Try “What is the latest AAPL quote?”, “Why is CRM’s forecast withheld?”, or “What are Adobe’s fundamentals?”';
}

// Dashboard controls and evidence assistant actions
$('companies').addEventListener('change', e => {
  const id = e.target.dataset.company;
  if (e.target.checked && selected.size < 3) selected.add(id);
  if (!e.target.checked) selected.delete(id);
  if (!selected.has(current)) changeFocus(selected.values().next().value);
  render();
  $('companies').querySelector(`[data-company="${id}"]`)?.focus();
});
$('rows').addEventListener('change', e => {
  const id = e.target.dataset.owned;
  if (!id) return;
  if (e.target.checked)
    owned.add(id);
  else
    owned.delete(id);
  render();
  $('rows').querySelector(`[data-owned="${id}"]`).focus()
});
$('rows').addEventListener('click', e => {
  const id = e.target.dataset.focus;
  if (id) {
    changeFocus(id);
    render();
    $('rows').querySelector(`[data-focus="${id}"]`).focus()
  }
});
$('profile').addEventListener('change', render);
$('scenario').addEventListener('change', () => {render()});
$('reset').addEventListener('click', reset);
$('ask').addEventListener('submit', e => {
  e.preventDefault();
  const company = data.find(c => c.symbol === current);
  if (company) $('answer').textContent = brokerAnswer($('question').value, company)
});
$('risk').addEventListener('click', () => {
  $('question').value = 'What business risks does the filing report?';
  $('ask').requestSubmit()
});
$('target').addEventListener('click', () => {
  $('question').value = 'What is the price target for next month?';
  $('ask').requestSubmit()
});
// Format forecast outputs and display each model's gate checks.
const exactPct = value => Math.round(value * 100) + '%';

function forecasts(list) {
  const cards = [];
  $('forecasts').innerHTML =
      list.map(c => {
            const stale = $('scenario').value === 'stale' && c.id === current ||
                /trading sessions old/i.test(c.issue || '');
            const model = stale ? null : learn(c.history);
            const tested = !!model && model.tests >= 5;
            const passes = tested && model.hits > model.baselineHits;
            const label = !passes ? 'Withheld' :
                model.up >= .60   ? 'Buy signal' :
                model.up <= .40   ? 'Sell signal' :
                                    'Hold signal';
            const reason = stale ?
                'The recorded price series is stale. Refresh the ticker before using the forecast.' :
                forecastReason(c, model, label);
            cards.push(`<article class="reason-card"><h3>${safe(c.id)} · ${safe(c.name)}</h3>
    <strong>Fundamentals · ${safe(c.label)}</strong><p>${
                safe(fundamentalsReason(c, $('profile').value))}</p>
    <strong>20-session forecast · ${label}</strong><p>${safe(reason)}</p></article>`);
            const estimate = model ? exactPct(model.up) : '—';
            const check = model && model.tests ?
                `${model.hits}/${model.tests} vs. baseline ${model.baselineHits}/${model.tests}` :
                '—';
            const note = stale ? 'Stale prices' :
                !model         ? 'Insufficient price history or outcome variation' :
                !tested        ? 'Too few test windows' :
                !passes        ? 'Did not beat baseline' :
                                 '';
            return `<tr><td>${safe(c.id)}</td><td>${safe(model?.date ?? c.priceDate)}</td><td>${
                estimate}</td><td class="${
                label === 'Buy signal'      ? 'mint' :
                    label === 'Sell signal' ? 'warn' :
                                              ''}">${label}${
                note ? `<br><span class="small">${note}</span>` : ''}</td><td>${check}</td></tr>`;
          })
          .join('') ||
      '<tr><td colspan="5">Select a stock to see its forecast.</td></tr>';
  $('suggestionReasons').innerHTML = cards.join('') || '<p>Select a stock to see its reasons.</p>';
}

// Price history chart
function chart(list) {
  const canvas = $('chart');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const dens = Math.max(1, window.devicePixelRatio || 1);
  if (!width || !height) return;
  canvas.width = width * dens;
  canvas.height = height * dens;
  const ctx = canvas.getContext('2d');
  ctx.scale(dens, dens);
  const colors = ['#f3d477', '#82d6a2', '#e8edc9'];
  const series = list.filter(c => c.history?.length > 1);
  const start = series.map(c => c.history[0][0]).sort().at(-1);
  const points =
      series
          .map(c => {
            const prices = c.history.filter(([date]) => date >= start);
            return {
              id: c.id,
              values: prices.map(
                  ([date, value]) => [Date.parse(date), 100 * (value / prices[0][1] - 1)])
            };
          })
          .filter(c => c.values.length > 1);
  $('chartKey').innerHTML = points
                                .map(
                                    (c, i) => `<span style="color:${colors[i]}">${safe(c.id)} ${
                                        pct.format(c.values.at(-1)[1])}%</span>`)
                                .join('');
  if (!points.length) {
    ctx.fillStyle = '#b6c9b5';
    ctx.font = '14px system-ui';
    ctx.fillText('Select a stock with price history.', 12, 24);
    return
  }
  const dates = points.flatMap(p => p.values.map(v => v[0]));
  const values = points.flatMap(p => p.values.map(v => v[1]));
  const xMin = Math.min(...dates), xMax = Math.max(...dates);
  const yMin = Math.min(0, ...values), yMax = Math.max(0, ...values);
  const x = v => 54 + (v - xMin) / (xMax - xMin) * (width - 67);
  const y = v => height - 23 - (v - yMin) / (yMax - yMin || 1) * (height - 35);
  ctx.font = '12px system-ui';
  for (const v of new Set([yMin, 0, yMax])) {
    ctx.strokeStyle = '#3b5744';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(54, y(v));
    ctx.lineTo(width - 12, y(v));
    ctx.stroke();
    ctx.fillStyle = '#b6c9b5';
    ctx.fillText(Math.round(v) + '%', 3, y(v) + 4);
  }
  ctx.fillText(new Date(xMin).toISOString().slice(0, 10), 54, height - 4);
  const endText = new Date(xMax).toISOString().slice(0, 10);
  ctx.fillText(endText, width - 12 - ctx.measureText(endText).width, height - 4);
  points.forEach((c, i) => {
    ctx.strokeStyle = colors[i];
    ctx.lineWidth = 2;
    ctx.beginPath();
    c.values.forEach(([a, b], j) => j ? ctx.lineTo(x(a), y(b)) : ctx.moveTo(x(a), y(b)));
    ctx.stroke();
  });
}
// Load a new ticker through the API or the saved Apple example.
$('lookup').addEventListener('submit', async event => {
  event.preventDefault();
  const ticker = $('ticker').value.trim().toUpperCase();
  if (!/^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/.test(ticker)) {
    $('lookupStatus').textContent = 'Enter a ticker such as AAPL or SHOP.TO.';
    return;
  }
  const local = market.companies.find(c => c.symbol === ticker) ??
      (ticker === demoLookup.symbol ? demoLookup : null);
  if (offline && !local) {
    $('lookupStatus').textContent =
        'Start the StockLens service to look up new tickers. Offline mode includes the five starter companies and AAPL.';
    return
  }
  $('load').disabled = true;
  $('lookupStatus').textContent = 'Loading ' + ticker + '…';
  try {
    let company = local;
    let saved = offline;
    if (!offline) {
      try {
        const response = await fetch(
            '/api/stock?ticker=' + encodeURIComponent(ticker),
            {signal: AbortSignal.timeout(10000)});
        const fresh = await response.json();
        if (!response.ok) throw new Error(fresh.error);
        if (local && fresh.issue && fresh.priceDate === local.priceDate)
          saved = true;
        else
          company = fresh;
      } catch (error) {
        if (!local)
          throw new Error(
              'Live data is unavailable for ' + ticker +
              '. Try again or use the saved AAPL snapshot.');
        saved = true;
      }
    }
    const index = data.findIndex(c => c.symbol === ticker);
    if (index >= 0)
      data[index] = company;
    else
      data.push(company);
    const displaced = !selected.has(ticker) && selected.size === 3 ? current : null;
    if (displaced) selected.delete(displaced);
    selected.add(ticker);
    changeFocus(ticker);
    $('scenario').value = 'ready';
    render();
    $('lookupStatus').textContent = ticker + ' · ' + company.name +
        (saved ? ' · Saved snapshot ' + company.priceDate :
                 ' · Daily close from provider: ' + company.priceDate) +
        (displaced ? ' · Removed ' + displaced + ' from this comparison (3-stock limit)' : '') +
        (company.issue ? ' · ' + company.issue : '');
  } catch (error) {
    $('lookupStatus').textContent = error.message || 'Ticker lookup failed. Try again.'
  } finally {
    $('load').disabled = false
  }
});
window.addEventListener(
    'resize', () => chart(data.filter(c => selected.has(c.symbol)).map(snapshot)));
if (offline)
  $('lookupStatus').textContent =
      'Offline snapshot. Start the local service to look up additional tickers.';
// Refresh daily research for selected tickers
async function refreshResearch() {
  const tickers = [...selected];
  if (!tickers.length) return;
  $('refreshResearch').disabled = true;
  $('researchStatus').textContent = 'Refreshing completed closes and filings…';
  try {
    const results = await Promise.allSettled(tickers.map(async ticker => {
      const res = await fetch(
          '/api/stock?ticker=' + encodeURIComponent(ticker), {signal: AbortSignal.timeout(12000)});
      if (!res.ok) throw new Error(ticker);
      const fresh = await res.json();
      const index = data.findIndex(c => c.symbol === ticker);
      const old = data[index];
      if (!old || fresh.priceDate < old.priceDate) throw new Error(ticker);
      data[index] = {...fresh, risk: fresh.risk?.summary ? fresh.risk : old.risk};
    }));
    const unavailable = tickers.filter((_, i) => results[i].status === 'rejected');
    render();
    $('researchStatus').textContent = unavailable.length ?
        'Provider update unavailable for ' + unavailable.join(', ') +
            '. Check each displayed close date.' :
        'Selected research refreshed. Check reported close and filing dates.';
  } finally {
    $('refreshResearch').disabled = false;
  }
}

// Start the dashboard and enable provider actions when served over HTTP.
reset();
$('refreshResearch').addEventListener('click', refreshResearch);
$('refreshQuotes').addEventListener('click', refreshQuotes);
if (offline) {
  $('quoteStatus').textContent = 'Offline · start the local server for provider quotes.';
  $('refreshQuotes').disabled = true;
  $('refreshResearch').disabled = true;
} else {
  refreshQuotes();
  setInterval(refreshQuotes, 15000);
}
