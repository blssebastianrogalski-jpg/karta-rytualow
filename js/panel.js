// Panel studia: logowanie, plan dnia, pieczątki, karty bez aplikacji, sprzedaż voucherów, promocje.
(function () {
  const CFG = window.APP_CONFIG;
  const { esc, $, toast } = UI;
  const main = $('#main');
  const sheet = $('#sheet');
  const sheetIn = $('#sheetIn');
  let query = '';
  let searchTimer;
  let current = null;      // otwarta karta
  let currentPlan = null;  // pozycja planu dnia, z której otwarto kartę
  let currentPlanSvc = '';
  let currentVoucher = null; // voucher wizyty otwartej z planu ({code, paper}) albo null  // nazwa usługi z tej pozycji planu (z Booksy rozpoznaje pakiet)
  let pkgPlanned = null;    // umówione wizyty otwartej karty (do pakietu)
  let packageRender = 0;
  let currentDep = null;   // wpłacony zadatek do tej wizyty z planu (zadatek-wplacony.sql)
  let lastService = '';
  let tab = 'home';        // 'home' = klientki i plan dnia, 'sale' = sprzedaż vouchera, 'promo' = promocje
  let planDay = 0;         // 0 = plan na dziś, 1 = plan na jutro, 2 = kolejne dni
  let planMoreDay = null;  // dzień, na który „+” dodaje klientkę w widoku „Kolejne dni”
  const UPCOMING_AHEAD = 62; // nadchodzące wizyty na karcie klientki (tyle maksymalnie zwraca plan_range)
  const PLAN_AHEAD = 30;   // ile dni naprzód można układać plan
  const DAY_NAME = ['dziś', 'jutro'];
  const dateLabel = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  const dayLabel = (o) => o < 2 ? dateLabel(Rules.dayPL(o)) : 'kolejne dni';
  const planTarget = () => planDay < 2 ? Rules.dayPL(planDay) : (planMoreDay || Rules.dayPL(2));
  const targetName = () => planDay < 2 ? DAY_NAME[planDay] : dateLabel(planTarget());

  if (Api.demo) $('#demoBar').hidden = false;
  UI.registerSW();

  const MODE_LABEL = {
    stamp: 'Pojedynczy rytuał',
    package_buy: 'Zakup pakietu',
    package_visit: 'Wizyta z pakietu',
    voucher: 'Wizyta z vouchera',
    birthday: 'Rytuał urodzinowy −20%',
    referral: 'Pieczątka za polecenie',
    gap: 'Dodatkowa pieczątka za wolny termin',
    review: 'Pieczątka za opinię',
    booksy: 'Wizyta z Booksy (historia)',
    skipped: 'Odwołana',
    planned: 'Zaplanowana'
  };
  // Wizyty z historii Booksy (kind booksy) to tylko historia: nie liczą się jako wizyty zapisane w aplikacji.
  const appVisits = (c) => (c.visits || []).filter((v) => v.kind !== 'booksy');
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const fail = (e) => toast(e.message || 'Coś poszło nie tak.', 'error');
  const appUrl = () => CFG.APP_URL || new URL('./', location.href).href;
  // krótki link (?c=) po uruchomieniu krotki-link.sql, wcześniej długi klucz (?k=)
  const linkFor = (c) => appUrl() + (c.link_code ? '?c=' + encodeURIComponent(c.link_code) : '?k=' + encodeURIComponent(c.token));

  // ---------- logowanie ----------
  async function start() {
    let s = null;
    try { s = await Api.session(); } catch (e) { /* brak sesji */ }
    if (!s) return renderLogin();
    if (s.notStaff) return renderLogin('To konto nie ma dostępu do panelu studia.');
    $('#logoutBtn').hidden = false;
    renderHome();
  }

  function renderLogin(msg) {
    $('#logoutBtn').hidden = true;
    main.innerHTML = `
      <h1>Panel studia</h1>
      <form class="panel" id="loginForm">
        <div class="field"><label for="lEmail">E-mail</label><input class="input" id="lEmail" type="email" autocomplete="username" required ${Api.demo ? 'value="studio@demo.pl"' : ''}></div>
        <div class="field"><label for="lPass">Hasło</label><input class="input" id="lPass" type="password" autocomplete="current-password" required></div>
        <p class="error" id="lErr" role="alert" ${msg ? '' : 'hidden'}>${esc(msg || '')}</p>
        <button class="btn btn--gold" type="submit">Zaloguj</button>
      </form>
      ${Api.demo ? '<p class="small center">W trybie pokazowym hasło to <b>demo</b>.</p>' : ''}`;
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await Api.login($('#lEmail').value.trim(), $('#lPass').value);
        start();
      } catch (ex) { const el = $('#lErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }
  $('#logoutBtn').addEventListener('click', async () => { await Api.logout(); start(); });

  // ---------- ekran główny ----------
  function tabsHtml() {
    return `<div class="tabs tabs--three" role="tablist" aria-label="Sekcje panelu">
      <button role="tab" data-tab="home" aria-selected="${tab === 'home'}">Klientki</button>
      <button role="tab" data-tab="sale" aria-selected="${tab === 'sale'}">Sprzedaż vouchera</button>
      <button role="tab" data-tab="promo" aria-selected="${tab === 'promo'}">Promocje</button>
    </div>`;
  }
  function bindTabs() {
    main.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.tab === tab) return;
      tab = b.dataset.tab;
      renderHome();
    }));
  }

  async function renderHome() {
    if (tab === 'sale') return renderSale();
    if (tab === 'promo') return renderPromos();
    if (tab === 'integr') return Integracje.render(main, () => { tab = 'home'; renderHome(); });
    main.innerHTML = `
      ${tabsHtml()}
      <h1>Panel studia</h1>
      <div id="pushLog"></div>
      <button class="btn btn--gold" id="receiptBtn">Wystaw paragon</button>
      <button class="btn btn--line" id="newBtn">+ Nowa klientka bez aplikacji</button>
      <div id="smsAlert"></div>
      <div id="booksyAlert"></div>
      <div id="pickups"></div>
      <div id="risks"></div>
      <div id="reqs"></div>
      <div id="bdays"></div>
      <div id="refs"></div>
      <section style="display:flex;flex-direction:column;gap:10px">
        <div class="row"><span class="eyebrow" id="planTitle">Plan dnia · ${dayLabel(planDay)}</span></div>
        <div class="tabs tabs--small tabs--three" role="tablist" aria-label="Dzień planu">
          <button role="tab" data-plan-day="0" aria-selected="${planDay === 0}">Dziś</button>
          <button role="tab" data-plan-day="1" aria-selected="${planDay === 1}">Jutro</button>
          <button role="tab" data-plan-day="2" aria-selected="${planDay === 2}">Kolejne dni</button>
        </div>
        <div id="planPick" class="field" ${planDay === 2 ? '' : 'hidden'}>
          <label class="small" for="planDate">„+” przy klientce doda ją na dzień:</label>
          <input class="input" id="planDate" type="date" min="${Rules.dayPL(2)}" max="${Rules.dayPL(PLAN_AHEAD)}" value="${planMoreDay || Rules.dayPL(2)}" style="background:var(--surface)">
        </div>
        <div id="plan"><div class="spinner"></div></div>
        <p class="small" style="margin:0">Przycisk „+” przy klientce dodaje ją do planu. Pod wizytą możesz zmienić jej termin lub rytuał albo wybrać „Umów ponownie”, żeby dodać kolejną.</p>
      </section>
      <div id="gaps"></div>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">Moje dni wolne</span>
        <div id="absences"><div class="spinner"></div></div>
        <button class="btn btn--line" id="absAddBtn">+ Dodaj dzień wolny</button>
      </section>
      <div id="instStats"></div>
      <section style="display:flex;flex-direction:column;gap:10px">
        <label class="eyebrow" for="search">Klientki</label>
        <input class="input" id="search" type="search" placeholder="Szukaj po imieniu, nazwisku lub telefonie" value="${esc(query)}" style="background:var(--surface)">
        <div class="panel panel--tight" id="list"><div class="spinner"></div></div>
      </section>
      <button class="btn btn--ghost" id="integrBtn">Integracje: Booksy i Kalendarz Google</button>
      <section class="panel" id="ownerPushBox" style="gap:8px" hidden></section>`;
    bindTabs();
    $('#newBtn').addEventListener('click', () => openNewCard());
    $('#receiptBtn').addEventListener('click', () => openReceipt());
    $('#integrBtn').addEventListener('click', () => { tab = 'integr'; renderHome(); window.scrollTo(0, 0); });
    document.querySelectorAll('[data-plan-day]').forEach((b) => b.addEventListener('click', () => {
      planDay = +b.dataset.planDay;
      document.querySelectorAll('[data-plan-day]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      $('#planTitle').textContent = 'Plan dnia · ' + dayLabel(planDay);
      $('#planPick').hidden = planDay !== 2;
      loadPlan(); loadList();
    }));
    $('#planDate').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v && v >= Rules.dayPL(2) && v <= Rules.dayPL(PLAN_AHEAD)) planMoreDay = v;
      else { e.target.value = planTarget(); UI.toast('Wybierz dzień od pojutrza do ' + PLAN_AHEAD + ' dni naprzód.'); }
      loadList();
    });
    $('#absAddBtn').addEventListener('click', openAbsenceAdd);
    loadOwnerPush();
    loadPushLog();
    $('#search').addEventListener('input', (e) => { query = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(loadList, 250); });
    Promise.all([loadRefs(), loadAbsences()]).then(loadPlan);
    loadList();
    loadInstallStats();
    loadRequests();
    loadSmsAlert();
    loadBooksyAlert();
    loadPickups();
    loadRisks();
    loadGaps();
  }

  // ---------- wolne terminy (po odwołaniu wysyłają się same, zwykłe luki tylko ręcznie z „Wolne godziny”) ----------
  const GAP_STATUS = { pending: 'wyślę za kilka minut', open: 'wysłana, czeka na chętną', closed: 'zajęta albo minęła', skipped: 'nie wysłana' };
  const GAP_DAYS = 5;      // dziś + tyle dni naprzód
  let gapOpen = false;     // „Wolne godziny” domyślnie zwinięte
  const CHANNEL = { both: 'Push i SMS', push: 'Tylko push', sms: 'Tylko SMS' };
  let gaps = [], forecast = null, gapChannel = 'both';
  const range = (g) => hhmm(g.start_at) + '–' + hhmm(g.end_at);
  const bigDay = (d) => d === Rules.dayPL(0) ? 'Dziś' : d === Rules.dayPL(1) ? 'Jutro' : dateLabel(d).replace(/^./, (ch) => ch.toUpperCase());
  // Ostrzeżenie: SMS-y nie wychodzą (SMSPLANET bez środków albo problem z telefonem studia)
  // Booksy: gdy skrypt Google przestał się łączyć (np. projekt trafił do kosza), ostrzeżenie na górze panelu.
  async function loadBooksyAlert() {
    let s = null;
    try { s = Api.booksyStatus ? await Api.booksyStatus() : null; } catch (e) { s = null; }
    const box = $('#booksyAlert');
    if (!box) return;
    const quiet = s && s.connected && s.script_last_seen ? Date.now() - new Date(s.script_last_seen) : 0;
    if (quiet < 60 * 60000) { box.innerHTML = ''; return; }
    const when = new Date(s.script_last_seen).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
    box.innerHTML = `<div class="hint hint--error" style="display:flex;flex-direction:column;gap:10px">
      <span><span class="strong">Rezerwacje z Booksy nie dopisują się.</span> Skrypt Google na koncie studia nie odezwał się od ${esc(when)}. Nowe wizyty z Booksy nie trafiają do planu ani do Wolnego Okienka. Sprawdź na koncie jrtwojecialo@gmail.com, czy projekt skryptu nie jest w koszu i czy działa jego reguła.</span>
      <span style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn btn--line btn--sm" href="https://script.google.com/home/triggers" target="_blank" rel="noopener">Otwórz reguły skryptu</a></span>
    </div>`;
  }

  async function loadSmsAlert() {
    const box = $('#smsAlert');
    let a = null;
    try { a = await Api.smsAlert(); } catch (e) { a = null; } // baza jeszcze bez ostrzeżeń o SMS-ach
    if (!box) return;
    if (!a || !a.n) { box.innerHTML = ''; return; }
    const when = new Date(a.last_at).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
    const phone = /^Telefon studia/.test(a.error || '');
    box.innerHTML = `<div class="hint hint--error" style="display:flex;flex-direction:column;gap:10px">
      <span><span class="strong">SMS-y nie wychodzą.</span> Przez ostatnią dobę ${a.n} ${UI.plural(a.n, 'SMS nie wyszedł', 'SMS-y nie wyszły', 'SMS-ów nie wyszło')} (ostatnio ${esc(when)})${a.error ? ': ' + esc(a.error) : ''}.${phone ? ' Sprawdź, czy telefon studia ma internet i czy aplikacja SMS Gateway jest włączona (Online).' : /środk/i.test(a.error || '') ? '' : ' Najczęściej to brak środków w SMSPLANET.'} Klientki z aplikacją dostały push.</span>
      <span style="display:flex;gap:8px;flex-wrap:wrap">
        ${phone ? '' : '<a class="btn btn--line btn--sm" href="https://panel.smsplanet.pl/" target="_blank" rel="noopener">Doładuj SMSPLANET</a>'}
        <button class="btn btn--ghost btn--sm" id="smsAlertHide">Ukryj</button>
      </span>
    </div>`;
    $('#smsAlertHide').addEventListener('click', async () => {
      try { await Api.smsAlertDismiss(); } catch (e) { /* zostaw */ }
      box.innerHTML = '';
    });
  }

  // ---------- vouchery papierowe do odbioru w studiu (zamówienia ze sklepu, forma „papierowy, odbiór osobisty”) ----------
  // Lista zamówień: fragment kodu w sklepie (wordpress/odbior-voucherow.php). Komu wysłałam wiadomość: vouchery-odbior.sql.
  // Jedna opcja wysyłki (decyzja 2026-12-11): „Voucher w skrzynce” = skrzynka na zamek szyfrowy (kod z ustawień w bazie).
  // „Voucher gotowy” zostaje tylko jako nazwa we wcześniejszej historii wysyłek.
  // Wiadomość: push (gdy kupująca ma kartę z powiadomieniami) i SMS; bez polskiego numeru komórkowego: e-mail przez sklep.
  const PICKUP_MODE = { gotowy: 'Voucher gotowy', skrzynka: 'Voucher w skrzynce' };
  // Kiedy można odebrać voucher ze skrzynki (wstawiane do wiadomości „Voucher w skrzynce”)
  const PICKUP_BOX_HOURS = 'od poniedziałku do piątku od 8:00 do 17:00, a w soboty od 9:00 do 13:00'
  let pickupOrders = [], pickupSent = {}, pickupHidden = new Set(), boxCode = null;
  const phonePL = (p) => {
    const raw = String(p || '').trim(), d = raw.replace(/\D/g, '');
    if (raw.startsWith('+')) return /^48[1-9]\d{8}$/.test(d);
    return /^(0048|48)?[1-9]\d{8}$/.test(d);
  };
  const isVoucherItem = (it) => /voucher/i.test(it.name) && !/koperta/i.test(it.name);
  const pickupItems = (o) => (o.items || []).map((it) => esc(it.name) + (it.qty > 1 ? ' × ' + it.qty : '') +
    ((it.codes || []).length ? ' <span class="small">(kod ' + esc(it.codes.join(', ')) + ')</span>' : '')).join('<br>');
  const pickupWhen = (iso) => iso ? new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) : '';

  async function loadPickups() {
    const box = $('#pickups');
    if (!box) return;
    let sent = [], hidden = [];
    try {
      // lista ręcznie usuniętych: gdy vouchery-odbior-ukryj.sql jeszcze nie uruchomione, okienko działa jak dotąd
      [pickupOrders, sent, boxCode, hidden] = await Promise.all([Api.pickupOrders(), Api.pickupsSent(), Api.boxCode(),
        Api.pickupsHidden().catch(() => [])]);
    } catch (e) {
      // przed instalacją fragmentu w sklepie albo przed uruchomieniem vouchery-odbior.sql okienka po prostu nie ma
      if (/nie ma jeszcze fragmentu|could not find the function|schema cache/i.test(e.message || '')) { box.innerHTML = ''; return; }
      box.innerHTML = `<div class="hint hint--error" style="display:flex;flex-direction:column;gap:8px">
        <span><span class="strong">Nie mogę pobrać voucherów do odbioru.</span> ${esc(e.message || '')}</span>
        <span><button class="btn btn--ghost btn--sm" id="pkRetry">Spróbuj ponownie</button></span></div>`;
      $('#pkRetry').addEventListener('click', loadPickups);
      return;
    }
    pickupSent = {};
    (sent || []).forEach((s) => { pickupSent[String(s.order_id)] = s; });
    pickupHidden = new Set((hidden || []).map((x) => String(x && typeof x === 'object' ? Object.values(x)[0] : x)));
    // Znika z panelu: zamówienie, do którego wiadomość wyszła (SMS, push albo e-mail), i zamówienie usunięte ręcznie.
    // Zostaje: gdy po kliknięciu nic nie wyszło (brak numeru, e-maila i powiadomień).
    const delivered = (s) => !!(s && (s.sms || s.push || s.email));
    const open = pickupOrders.filter((o) => !delivered(pickupSent[String(o.order_id)]) && !pickupHidden.has(String(o.order_id)));
    if (!open.length) { box.innerHTML = ''; return; }
    const tel = (p) => String(p || '').replace(/[^\d+]/g, '');
    const row = (o, i) => {
      const s = pickupSent[String(o.order_id)];
      return `<div style="display:flex;flex-direction:column;gap:4px${i ? ';padding-top:10px;border-top:1px solid var(--line-soft)' : ''}">
        <span class="strong" style="color:var(--text)">${esc(o.name || 'Bez imienia')} <span class="small">· zamówienie nr ${esc(o.order_number)}</span></span>
        <span class="small" style="color:var(--text)">${pickupItems(o)}</span>
        <span class="small" style="color:var(--text-2)">opłacone ${esc(pickupWhen(o.paid_at))}${o.phone ? ' · ' + esc(o.phone) : ' · bez telefonu'}</span>
        ${o.note ? `<span class="small" style="color:var(--text);font-style:italic">„${esc(o.note)}”</span>` : ''}
        ${s ? `<span class="small" style="color:var(--danger)">${esc(PICKUP_MODE[s.mode])}: kliknięte ${esc(pickupWhen(s.sent_at))}, ale nic nie wyszło. Zadzwoń albo usuń z listy.</span>` : ''}
        <div class="btn-row" style="margin-top:4px">
          <button class="btn btn--gold btn--sm" data-pk="skrzynka" data-order="${o.order_id}">Voucher w skrzynce</button>
          <button class="btn btn--line btn--sm" data-pkhide="${o.order_id}">Usuń z listy</button>
        </div>
        <div class="btn-row">
          ${o.phone ? `<a class="btn btn--ghost btn--sm" href="tel:${esc(tel(o.phone))}">Zadzwoń</a>` : ''}
          ${o.admin_url ? `<a class="btn btn--ghost btn--sm" href="${esc(o.admin_url)}" target="_blank" rel="noopener">Zamówienie w sklepie</a>` : ''}
        </div>
      </div>`;
    };
    box.innerHTML = `
      <div class="panel panel--gold" style="padding:14px 16px;gap:10px">
        <span class="eyebrow eyebrow--gold">${open.length === 1 ? 'Voucher do odbioru w studiu' : 'Vouchery do odbioru w studiu: ' + open.length}</span>
        <span class="small" style="color:var(--text-2);margin-top:-4px">Zamówienia ze sklepu z formą papierową i odbiorem osobistym. Gdy voucher jest w skrzynce, kliknij „Voucher w skrzynce”. Przed wysłaniem zobaczysz wiadomość do klientki. Po wysłaniu zamówienie zniknie z listy. „Usuń z listy” chowa je bez wysyłania wiadomości.</span>
        ${open.map((o, i) => row(o, i)).join('')}
        <span class="small" style="color:var(--text-2);padding-top:8px;border-top:1px solid var(--line-soft)">Kod do zamka skrzynki: <b>${esc(boxCode || '')}</b> · <button class="linkbtn" id="pkCode">Zmień</button></span>
      </div>`;
    box.querySelectorAll('[data-pk]').forEach((b) => b.addEventListener('click', () =>
      openPickupMsg(pickupOrders.find((o) => o.order_id === +b.dataset.order), b.dataset.pk)));
    box.querySelectorAll('[data-pkhide]').forEach((b) => b.addEventListener('click', () => hidePickup(+b.dataset.pkhide)));
    const codeBtn = $('#pkCode');
    if (codeBtn) codeBtn.addEventListener('click', openBoxCode);
    if (location.hash === '#odbiory') { history.replaceState(null, '', location.pathname); box.scrollIntoView({ block: 'start' }); }
  }

  async function hidePickup(orderId) {
    const o = pickupOrders.find((x) => x.order_id === orderId);
    if (!o) return;
    if (!(await UI.ask('Usunąć z listy zamówienie nr ' + o.order_number + (o.name ? ' (' + o.name + ')' : '') + '? Nie wyślę żadnej wiadomości, a w sklepie nic się nie zmieni.', 'Usuń z listy'))) return;
    try {
      await Api.pickupHide(orderId, true);
      toast('Usunięte z listy: zamówienie nr ' + o.order_number + '.', 'success');
      loadPickups();
    } catch (ex) {
      toast(/could not find the function|schema cache/i.test(ex.message || '') ? 'Usuwanie z listy zadziała po uruchomieniu SQL vouchery-odbior-ukryj.sql.' : 'Nie udało się usunąć: ' + ex.message, 'error');
    }
  }

  function openBoxCode() {
    openSheet(`${bar('Kod do zamka skrzynki')}
      <form class="panel" id="bcForm" novalidate>
        <div class="field"><label for="bcCode">Kod (same cyfry)</label><input class="input" id="bcCode" inputmode="numeric" maxlength="8" value="${esc(boxCode || '')}"></div>
        <p class="small" style="margin:0">Ten kod wpisuję do wiadomości „Voucher w skrzynce”. Po zmianie kodu na zamku zmień go też tutaj. Osoby, które dostały wcześniejsze wiadomości, znają stary kod.</p>
        <p class="error" id="bcErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit">Zapisz kod</button>
      </form>`);
    $('#bcForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        boxCode = await Api.boxCodeSet($('#bcCode').value.trim());
        toast('Zapisany kod do zamka: ' + boxCode, 'success');
        closeSheet(); loadPickups();
      } catch (ex) { const el = $('#bcErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }

  // Treść wiadomości (krótka: bez nazwy vouchera i adresu, klientka zna je z zamówienia). o: { pani, greet, code, first }
  function pickupText(order, mode, o) {
    const items = (order.items || []).filter(isVoucherItem);
    const many = items.reduce((a, it) => a + (it.qty || 1), 0) > 1;
    const P = o.pani ? 'Panią' : 'Pana', Pd = o.pani ? 'Pani' : 'Panu';
    const what = many ? 'Vouchery' : 'Voucher', it = many ? 'je' : 'go';
    const lines = ['Dzień dobry' + (o.greet ? ' ' + o.greet : '') + '.'];
    lines.push('Dziękuję za zamówienie. ' + what + (many ? ' czekają' : ' czeka') + ' na ' + P + ' w skrzynce przy studiu. ' +
      'Można ' + it + ' odebrać bez umawiania się, ' + PICKUP_BOX_HOURS + '.');
    lines.push('Jak odebrać:\n' +
      '1. Proszę ustawić na zamku kod ' + (o.code || '') + '.\n' +
      '2. Przekręcić gałkę w prawo i otworzyć skrzynkę.\n' +
      '3. Wyjąć ' + (many ? 'vouchery' : 'voucher') + ' z karteczką z imieniem' + (o.first ? ' „' + o.first + '”' : ' ' + (o.pani ? 'Pani' : 'Pana')) + '. Jeśli kopert jest kilka, proszę wziąć tylko ' + (many ? 'te' : 'tę') + ' z tym imieniem.\n' +
      '4. Zamknąć skrzynkę i przestawić zamek na dowolną inną liczbę.');
    lines.push('W razie pytań: ' + CFG.PHONE + '.');
    lines.push('Ciepło pozdrawiam,\nJustyna');
    return lines.join('\n\n');
  }
  function pickupPush(mode, code, viaSms) {
    return { title: 'Twój voucher czeka w skrzynce', body: 'Kod do zamka: ' + code + '. ' + (viaSms ? 'Jak odebrać, napisałam Ci w SMS-ie.' : 'Przekręć gałkę w prawo, weź kopertę ze swoim imieniem i przestaw zamek na inną liczbę.') };
  }

  function openPickupMsg(order, mode) {
    if (!order) return;
    const first = String(order.first_name || order.name || '').trim().split(/\s+/)[0] || '';
    let pani = guessPani(first), edited = false;
    const sms = phonePL(order.phone);
    const mail = !sms && EMAIL_RE.test(order.email || '');
    const prev = pickupSent[String(order.order_id)];
    const night = () => { const h = +new Date().toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Warsaw' }); return h >= 21 || h < 8; };
    const route = sms
      ? 'SMS z numeru studia na ' + order.phone + ' i push, jeśli ta osoba ma kartę z powiadomieniami.'
      : mail ? 'Brak polskiego numeru komórkowego, więc wiadomość pójdzie e-mailem na ' + order.email + ' (jako notatka do zamówienia ze sklepu) i push, jeśli ma kartę.'
        : 'Brak numeru komórkowego i e-maila: wyślę tylko push, jeśli ta osoba ma kartę. Lepiej zadzwoń.';
    openSheet(`${bar(PICKUP_MODE[mode])}
      <p class="lead" style="margin-top:-8px">${esc(order.name || '')} · zamówienie nr ${esc(order.order_number)}</p>
      <form class="panel" id="pkForm" novalidate>
        ${prev ? `<p class="hint" style="margin:0">Już wysłałam wiadomość „${esc(PICKUP_MODE[prev.mode])}” ${esc(pickupWhen(prev.sent_at))}. Ta pójdzie jeszcze raz.</p>` : ''}
        <span class="eyebrow">Zwrot grzecznościowy</span>
        <div class="btn-row">
          <label class="check" style="flex:1"><input type="radio" name="pkForm" value="pani" ${pani ? 'checked' : ''}> <span>Pani</span></label>
          <label class="check" style="flex:1"><input type="radio" name="pkForm" value="pan" ${pani ? '' : 'checked'}> <span>Pan</span></label>
        </div>
        <div class="field"><label for="pkGreet">Jak się zwracam (po „Dzień dobry”)</label><input class="input" id="pkGreet" maxlength="40" value="${esc(greetFor(first, pani))}"></div>
        <div class="field"><label for="pkText">Treść wiadomości (możesz ją zmienić)</label><textarea class="input" id="pkText" rows="16"></textarea></div>
        <span class="small" id="pkCount" style="margin-top:-6px"></span>
        <p class="small" style="margin:0">${esc(route)}</p>
        <p class="error" id="pkNight" role="status" ${night() ? '' : 'hidden'} style="margin:0">Jest pora ciszy nocnej (21:00–8:00). Możesz też wysłać wiadomość rano.</p>
        <p class="error" id="pkErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="pkSend">Wyślij wiadomość</button>
      </form>`);
    const ta = $('#pkText');
    const count = () => {
      const n = ta.value.trim().length;
      $('#pkCount').textContent = n + ' znaków' + (sms ? ' · ' + smsParts(ta.value.trim()) + ' ' + UI.plural(smsParts(ta.value.trim()), 'część', 'części', 'części') + ' SMS' : '');
      $('#pkSend').disabled = n < 10 || (sms && n > SMS_MAX);
      if (sms && n > SMS_MAX) { $('#pkErr').textContent = 'SMS może mieć najwyżej ' + SMS_MAX + ' znaków.'; $('#pkErr').hidden = false; } else $('#pkErr').hidden = true;
    };
    const fill = () => { ta.value = pickupText(order, mode, { pani, greet: $('#pkGreet').value.trim(), code: boxCode, first }); count(); };
    fill();
    ta.addEventListener('input', () => { edited = true; count(); });
    $('#pkGreet').addEventListener('input', () => { if (!edited) fill(); });
    sheetIn.querySelectorAll('input[name="pkForm"]').forEach((r) => r.addEventListener('change', async () => {
      const next = r.value === 'pani';
      if (next === pani) return;
      if (edited && !(await UI.ask('Ułożyć treść od nowa? Twoje ręczne zmiany w treści zostaną zastąpione.', 'Ułóż od nowa'))) {
        sheetIn.querySelector('input[name="pkForm"][value="' + (pani ? 'pani' : 'pan') + '"]').checked = true; return;
      }
      pani = next; edited = false; $('#pkGreet').value = greetFor(first, pani); fill();
    }));
    $('#pkForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      const btn = $('#pkSend');
      btn.disabled = true; btn.textContent = 'Wysyłam…';
      try {
        const push = pickupPush(mode, boxCode, sms);
        const res = await Api.pickupSend({ order_id: order.order_id, order_number: order.order_number, name: order.name, phone: order.phone,
          mode, sms: text, push_title: push.title, push_body: push.body });
        let emailed = false;
        try {
          const n = await Api.pickupNote(order.order_id, { mode, text, email: !res.sms && mail });
          emailed = !!(n && n.email);
          if (emailed) await Api.pickupEmail(order.order_id);
        } catch (ex) { if (!res.sms && mail) toast('E-mail nie wyszedł: ' + ex.message, 'error'); }
        const via = [res.push && 'push', res.sms && 'SMS', emailed && 'e-mail'].filter(Boolean);
        if (via.length) toast('Wysłane: ' + via.join(' i ') + '.', 'success');
        else toast('Nic nie wyszło: brak numeru, e-maila i powiadomień. Zadzwoń do tej osoby.', 'error');
        closeSheet(); loadPickups();
      } catch (ex) {
        const el = $('#pkErr'); el.textContent = ex.message; el.hidden = false;
        btn.disabled = false; btn.textContent = 'Wyślij wiadomość';
      }
    });
  }

  // ---------- rezerwacje osób z historią odwołań (Regulamin wizyt, pkt 3 i 5) ----------
  // Panel tylko ostrzega. SMS do klientki wychodzi wyłącznie po kliknięciu „Wyślij SMS”.
  const INC_KIND = { cancel: 'odwołanie ponad 24 h przed', late: 'odwołanie później niż 24 h przed', noshow: 'nie przyszła' };
  const INC_SRC = { booksy: 'Booksy', app: 'aplikacja', panel: 'panel', manual: 'wpis ręczny' };
  const RISK_SRC = { booksy: 'rezerwacja w Booksy', app: 'prośba o termin w aplikacji', plan: 'wpis w planie' };
  const VIA_PHONE = CFG.SMS_VIA === 'telefon';
  const SMS_MAX = VIA_PHONE ? 1530 : 459;
  const NUM_WORD = { 2: 'dwie', 3: 'trzy', 4: 'cztery' };
  const shortDay = (iso) => new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'numeric', timeZone: 'Europe/Warsaw' });
  const incLine = (l) => (l || []).map((i) => shortDay(i.at) + ' (' + (INC_KIND[i.kind] || i.kind).replace('odwołanie później niż 24 h przed', 'późne odwołanie').replace('odwołanie ponad 24 h przed', 'odwołanie') + ')').join(', ');
  const riskReason = (r) => r.rule === 'year'
    ? r.n + ' ' + UI.plural(r.n, 'nieodbyta wizyta', 'nieodbyte wizyty', 'nieodbytych wizyt') + ' w tym roku: ' + incLine(r.list)
    : 'Dwie ostatnie rezerwacje odwołane: ' + incLine(r.list);
  // „pon. 16.11, 14:00”
  const smsWhen = (day, iso) => ['niedz.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'][new Date(day + 'T12:00:00').getDay()] + ' ' +
    day.slice(8, 10) + '.' + day.slice(5, 7) + (iso ? ', ' + hhmm(iso) : '');
  // Pani czy Pan: po imieniu (w polskich imionach żeńskich zwykle końcówka -a); w oknie SMS da się zmienić
  const MALE_A = ['kuba', 'barnaba', 'bonawentura', 'kosma', 'jarema', 'dyzma', 'zawisza', 'sasza', 'misza', 'nikita', 'luca', 'andrea'];
  const FEMALE = ['beatrycze', 'noemi', 'miriam', 'nel', 'abigail', 'ingrid', 'karmen', 'carmen', 'rut', 'dagmar', 'ines', 'inez', 'iris', 'margot', 'nicole', 'vivien', 'lilian', 'agnes', 'dolores', 'mercedes'];
  function guessPani(name) {
    const f = String(name || '').trim().split(/\s+/)[0].toLowerCase();
    if (!f) return true;
    if (FEMALE.includes(f)) return true;
    if (MALE_A.includes(f)) return false;
    return f.endsWith('a');
  }
  // Ciepły zwrot po imieniu (wołacz zdrobnienia), ta sama lista co w życzeniach urodzinowych (call_name w bazie)
  const CALL = { Anna: 'Aniu', Ania: 'Aniu', Hanna: 'Haniu', Katarzyna: 'Kasiu', Kasia: 'Kasiu', Magdalena: 'Madziu', Magda: 'Madziu',
    'Małgorzata': 'Gosiu', Gosia: 'Gosiu', Joanna: 'Asiu', Asia: 'Asiu', Barbara: 'Basiu', Agnieszka: 'Agnieszko',
    Marta: 'Martusiu', Renata: 'Renatko', Justyna: 'Justynko', Ewa: 'Ewuniu', Dorota: 'Dorotko', Zuzanna: 'Zuziu',
    Sylwia: 'Sylwio', Paulina: 'Paulinko', Patrycja: 'Patrycjo', Monika: 'Moniko', Karolina: 'Karolinko', Jolanta: 'Jolu',
    Iwona: 'Iwonko', Daria: 'Dario', 'Bożena': 'Bożenko', 'Bożenna': 'Bożenko', Aleksandra: 'Olu', Ola: 'Olu', Adrianna: 'Adrianno',
    Beata: 'Beatko', 'Elżbieta': 'Elu', Ela: 'Elu', Natalia: 'Natalko', Weronika: 'Weroniko', Julia: 'Julio', Alicja: 'Alu',
    Emilia: 'Emilko', Kinga: 'Kingo', Izabela: 'Izo', Aneta: 'Anetko', Edyta: 'Edytko', Klaudia: 'Klaudio', Wioletta: 'Wioletko',
    Teresa: 'Tereso', 'Grażyna': 'Grażynko', Danuta: 'Danusiu', Halina: 'Halinko', Krystyna: 'Krysiu', Urszula: 'Ulu',
    Wiktoria: 'Wiktorio', Maria: 'Marysiu', Marysia: 'Marysiu', Martyna: 'Martynko', Kamila: 'Kamilko', Dominika: 'Dominiko',
    Angelika: 'Angeliko', Ilona: 'Ilonko', Lucyna: 'Lucynko', Anita: 'Anitko', Milena: 'Milenko', Oliwia: 'Oliwio',
    Gabriela: 'Gabrysiu', Ewelina: 'Ewelinko', Marzena: 'Marzenko', Sandra: 'Sandro', 'Mirosława': 'Mirko', Zofia: 'Zosiu',
    Wojtek: 'Wojtku', Wojciech: 'Wojtku', 'Radosław': 'Radku', 'Przemysław': 'Przemku', Marek: 'Marku', Piotr: 'Piotrze',
    Tomasz: 'Tomku', 'Paweł': 'Pawle', 'Michał': 'Michale', Krzysztof: 'Krzysiu', Adam: 'Adamie', 'Łukasz': 'Łukaszu',
    Jakub: 'Kubo', Kamil: 'Kamilu', Mateusz: 'Mateuszu', Andrzej: 'Andrzeju', Robert: 'Robercie', 'Rafał': 'Rafale',
    Dariusz: 'Darku', Grzegorz: 'Grzesiu', Jan: 'Janku', Marcin: 'Marcinie', Bartosz: 'Bartku', Sebastian: 'Sebastianie' };
  function callName(name) {
    const w = String(name || '').trim().split(/\s+/)[0] || '';
    const n = w ? w.charAt(0).toLocaleUpperCase('pl-PL') + w.slice(1).toLocaleLowerCase('pl-PL') : '';
    if (!n) return '';
    if (CALL[n]) return CALL[n];
    if (/ia$/.test(n)) return n.replace(/a$/, 'u');
    if (/a$/.test(n)) return n.replace(/a$/, 'o');
    return n;
  }
  const greetFor = (name, pani) => { const c = callName(name); return (pani ? 'Pani' : 'Panie') + (c ? ' ' + c : ''); };
  const longDay = (day) => new Date(day + 'T12:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
  const todayPL = () => Rules.dayPL(0);
  // Termin wpłaty zadatku: jutro, ale najpóźniej dzień przed wizytą (przy wizycie jutro lub dziś: dzisiaj)
  function payByDefault(day) {
    const tomorrow = Rules.dayPL(1);
    if (!day || day > tomorrow) return tomorrow;
    return todayPL();
  }
  const NUM_F = { 1: 'jedna', 2: 'dwie', 3: 'trzy', 4: 'cztery' };
  const NUM_ADJ = { 1: 'wcześniejsza', few: 'wcześniejsze', many: 'wcześniejszych' };
  // o: { greet, extra, payBy } — pola z okna SMS
  function riskSms(a, pani, o) {
    o = o || {};
    const P = pani ? 'Pani' : 'Pana';
    const year = (a.reasons || []).find((r) => r.rule === 'year');
    const row = (a.reasons || []).find((r) => r.rule === 'row');
    const visitDay = longDay(a.day);
    const lines = [];
    lines.push('Dzień dobry' + (o.greet ? ' ' + o.greet : '') + '.');
    lines.push(a.source === 'app' && !a.visit_at
      ? 'Dziękuję za wiadomość i prośbę o termin ' + visitDay + '.'
      : 'Dziękuję, że ' + (pani ? 'wybrała Pani' : 'wybrał Pan') + ' termin ' + visitDay + (a.visit_at ? ', godz. ' + hhmm(a.visit_at) : '') + '.');
    if (o.extra && o.extra.trim()) lines.push(o.extra.trim());

    let why, rule, lost;
    if (year) {
      const list = year.list || [];
      const n = year.n || list.length || 2;
      const kinds = list.map((i) => i.kind);
      const allLate = kinds.length && kinds.every((k) => k === 'late');
      const allNo = kinds.length && kinds.every((k) => k === 'noshow');
      const last = list.length ? list[list.length - 1] : null;
      const lastToday = last && new Date(last.at).toLocaleDateString('en-CA', { timeZone: 'Europe/Warsaw' }) === todayPL();
      let subject, many;
      if (lastToday) {
        const m = n - 1;
        subject = 'Dzisiejsza wizyta i ' + (m < 5 ? (NUM_F[m] || m) + ' ' + (m === 1 ? NUM_ADJ[1] : NUM_ADJ.few) : m + ' ' + NUM_ADJ.many);
        many = false;
      } else {
        subject = 'W tym roku ' + (n < 5 ? (NUM_F[n] || n) + ' ' + P + ' wizyty' : n + ' ' + P + ' wizyt');
        many = n >= 5;
      }
      const odw = many ? 'zostało odwołanych' : 'zostały odwołane';
      const nie = many ? 'nie odbyło się' : 'nie odbyły się';
      why = subject + ' ' + (allLate ? odw + ' w czasie krótszym niż 24 godz. przed wizytą.'
        : allNo ? nie + ' bez wcześniejszego odwołania.'
        : odw + ' w czasie krótszym niż 24 godz. przed wizytą lub ' + nie + ' bez odwołania.');
      rule = allLate ? 'po dwóch odwołaniach krótszych niż 24 godziny przed wizytą'
        : 'po dwóch wizytach, które się nie odbyły (odwołanych krócej niż 24 godziny przed terminem lub bez odwołania),';
      lost = 'W takiej sytuacji nie mam już szansy zaproponować tego czasu osobie, która czeka na wolny termin.';
    } else {
      why = 'Dwie ostatnie ' + P + ' rezerwacje zostały odwołane, jedna po drugiej.';
      rule = 'po dwóch odwołaniach z rzędu';
      lost = 'Każdy taki termin trudno mi potem zaproponować osobie, która czeka na wolne miejsce.';
    }
    lines.push('Muszę jednak napisać o jednej ważnej rzeczy. ' + why);
    lines.push(lost);
    lines.push('Dlatego zgodnie z Regulaminem wizyt ' + rule + ' ' + 'kolejną rezerwację potwierdzam po wpłacie zadatku w wysokości 50% ceny rytuału.');
    lines.push('Zadatek można wpłacić tutaj (wybieramy rytuał i wpisujemy termin ' + a.day.slice(8, 10) + '.' + a.day.slice(5, 7) + '): https://twojecialotwojdobrostan.pl/produkt/zadatek-za-wizyte/');
    const payBy = o.payBy || payByDefault(a.day);
    lines.push('Proszę o wpłatę ' + (payBy <= todayPL() ? 'jeszcze dzisiaj' : 'do ' + longDay(payBy)) + '. Bez niej będę musiała zwolnić termin dla innej osoby.');
    lines.push('Zadatek zaliczę w całości na poczet ceny rytuału. Zgodnie z regulaminem nie podlega zwrotowi: jeśli wizyta zostanie odwołana i nie odbędzie się z ' + P + ' strony, zadatek przepada.');
    lines.push('Pełne zasady: twojecialotwojdobrostan.pl/regulamin-wizyt');
    lines.push('Wiem, że życie czasem układa plany po swojemu, i nie biorę tego do siebie. Zależy mi po prostu, żeby każdy termin w studiu mógł komuś posłużyć. Cieszę się na nasze spotkanie.');
    lines.push('Z troską o Twój Dobrostan,\nJustyna');
    return lines.join('\n');
  }
  // Z polskimi literami część SMS ma 70 znaków (dłuższy SMS: po 67), bez nich 160 (po 153).
  const smsParts = (t) => { const pl = VIA_PHONE && /[^\x00-\x7F]/.test(t); const one = pl ? 70 : 160, part = pl ? 67 : 153; return t.length <= one ? 1 : Math.ceil(t.length / part); };
  let risks = [];
  async function loadRisks() {
    const box = $('#risks');
    try { risks = await Api.riskAlerts(); } catch (e) { risks = []; } // baza jeszcze bez historii odwołań
    if (!box) return;
    const yday = Rules.dayPL(-1);
    const open = risks.filter((a) => a.status === 'new');
    const waiting = risks.filter((a) => a.status === 'sent' && a.day >= yday);
    const paid = risks.filter((a) => a.status === 'paid' && !a.deposit_settled_at);
    const done = risks.filter((a) => !open.includes(a) && !waiting.includes(a) && !paid.includes(a));
    if (!risks.length) { box.innerHTML = ''; return; }
    const when = (a) => (a.visit_at ? dateLabel(a.day) + ', ' + hhmm(a.visit_at) : dateLabel(a.day) + (a.source === 'app' ? ' (prośba, godzina do ustalenia)' : ''));
    const who = (a) => a.card_id ? `<button class="linkbtn" style="text-align:left;text-decoration:none;color:var(--text);font-weight:600;min-height:0;padding:0" data-open="${esc(a.card_id)}">${esc(a.name)}</button>` : `<span class="strong">${esc(a.name)}</span>`;
    const sep = (i) => i ? ';padding-top:10px;border-top:1px solid var(--line-soft)' : '';
    const doneLine = (a) => a.status === 'paid' ? 'zadatek ' + zl(a.deposit_amount) + (a.deposit_settled_at ? ', rozliczony ' + UI.fmtShort(a.deposit_settled_at) : '')
      : a.status === 'sent' ? 'SMS wysłany ' + UI.fmtShort(a.sms_at || a.handled_at) + ', zadatek nie wpłynął' : 'pominięte';
    box.innerHTML = `
      ${open.length ? `<div class="hint hint--error" id="ostrzezenia" style="display:flex;flex-direction:column;gap:12px">
        <span class="strong">${open.length === 1 ? 'Umówiła się osoba z historią odwołań' : 'Umówiły się osoby z historią odwołań: ' + open.length}</span>
        ${open.map((a, i) => `<div style="display:flex;flex-direction:column;gap:4px${sep(i)}">
          ${who(a)}
          <span class="strong gold">${esc(when(a))}${a.service ? ' · ' + esc(a.service) : ''}</span>
          <span class="small" style="color:var(--text-2)">${esc(RISK_SRC[a.source] || a.source)}${a.phone ? ' · ' + esc(a.phone) : ''}</span>
          ${(a.reasons || []).map((r) => `<span class="small" style="color:var(--text)">${esc(riskReason(r))}</span>`).join('')}
          <span class="small" style="color:var(--text-2)">Według regulaminu (pkt 5) ta wizyta wymaga zadatku 50%. Decyzja należy do Ciebie.</span>
          <button class="btn btn--gold btn--sm" data-risk-sms="${a.id}" style="margin-top:4px">Napisz SMS o zadatku</button>
          <div class="btn-row">
            <button class="btn btn--line btn--sm" data-risk-sent="${a.id}">✓ SMS wysłano</button>
            <button class="btn btn--line btn--sm" data-risk-paid="${a.id}">✓ Zadatek wpłacono</button>
          </div>
          <button class="linkbtn" data-risk-no="${a.id}" style="align-self:flex-start;min-height:34px;padding:0">Pomiń (bez zadatku)</button>
        </div>`).join('')}
      </div>` : ''}
      ${waiting.length ? `<section class="panel" id="${open.length ? 'czekaZadatek' : 'ostrzezenia'}" style="gap:12px">
        <span class="eyebrow eyebrow--gold">Czekam na zadatek · ${waiting.length}</span>
        ${waiting.map((a, i) => `<div style="display:flex;flex-direction:column;gap:4px${sep(i)}">
          ${who(a)}
          <span class="small" style="color:var(--text)">${esc(when(a))}${a.service ? ' · ' + esc(a.service) : ''}</span>
          <span class="small">SMS o zadatku wysłany ${esc(UI.fmtShort(a.sms_at || a.handled_at))}</span>
          <div class="btn-row" style="margin-top:4px">
            <button class="btn btn--gold btn--sm" data-risk-paid="${a.id}">✓ Zadatek wpłacono</button>
            <button class="btn btn--ghost btn--sm" data-risk-no="${a.id}">Nie wpłaci · pomiń</button>
          </div>
        </div>`).join('')}
      </section>` : ''}
      ${paid.length ? `<section class="panel panel--gold" style="gap:12px">
        <span class="eyebrow eyebrow--gold">Wpłacone zadatki · do odliczenia w dniu zabiegu</span>
        ${paid.map((a, i) => `<div style="display:flex;flex-direction:column;gap:4px${sep(i)}">
          <div class="row" style="align-items:baseline">${who(a)}<span class="strong gold">${zl(a.deposit_amount)}</span></div>
          <span class="small" style="color:var(--text)">${esc(when(a))}${a.service ? ' · ' + esc(a.service) : ''}</span>
          <span class="small">Wpłacony ${esc(UI.fmtShort(a.deposit_paid_at))}. W planie dnia przy tej wizycie zobaczysz przypomnienie.</span>
          <div class="btn-row" style="margin-top:4px">
            <button class="btn btn--line btn--sm" data-dep-settle="${a.id}">Rozliczony</button>
            <button class="btn btn--ghost btn--sm" data-dep-undo="${a.id}">Cofnij wpłatę</button>
          </div>
        </div>`).join('')}
      </section>` : ''}
      ${done.length ? `<details class="panel" style="padding:14px 16px;gap:8px">
        <summary class="eyebrow" style="cursor:pointer">Historia odwołań · załatwione (14 dni): ${done.length}</summary>
        <div style="display:flex;flex-direction:column;gap:2px;margin-top:8px">${done.map((a) => `<div class="list-row" style="flex-direction:column;align-items:flex-start;gap:2px"><span>${esc(a.name)}</span><span class="small">${esc(when(a))} · ${esc(doneLine(a))}</span></div>`).join('')}</div>
      </details>` : ''}`;
    const find = (id) => risks.find((a) => a.id === +id);
    const act = (sel, fn) => box.querySelectorAll(sel).forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await fn(b); } catch (e) { fail(e); }
      loadRisks();
    }));
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open)));
    box.querySelectorAll('[data-risk-sms]').forEach((b) => b.addEventListener('click', () => openRiskSms(find(b.dataset.riskSms))));
    box.querySelectorAll('[data-risk-paid]').forEach((b) => b.addEventListener('click', () => openDeposit(find(b.dataset.riskPaid))));
    act('[data-risk-sent]', async (b) => { await Api.riskAlertSmsMark(+b.dataset.riskSent); toast('Zapisane: SMS wysłany. Czekam na zadatek.'); });
    act('[data-risk-no]', async (b) => {
      if (!(await UI.ask('Pominąć? Ta osoba zniknie z listy, a wizyta zostanie bez zadatku.', 'Pomiń'))) return;
      await Api.riskAlertDismiss(+b.dataset.riskNo); toast('Pominięte. Nic nie zostało wysłane.');
    });
    act('[data-dep-settle]', async (b) => {
      if (!(await UI.ask('Oznaczyć zadatek jako rozliczony? Zniknie z planu dnia. Użyj też, gdy zadatek przepadł po odwołaniu.', 'Rozliczony'))) return;
      await Api.riskAlertDepositSettle(+b.dataset.depSettle); toast('Zadatek rozliczony.'); loadPlan();
    });
    act('[data-dep-undo]', async (b) => {
      if (!(await UI.ask('Cofnąć wpłatę zadatku? Kwota zniknie z planu dnia.', 'Cofnij'))) return;
      await Api.riskAlertDepositUndo(+b.dataset.depUndo); toast('Wpłata cofnięta.'); loadPlan();
    });
    if (location.hash === '#ostrzezenia' && (open.length || waiting.length)) { history.replaceState(null, '', location.pathname); box.scrollIntoView({ block: 'start' }); }
  }

  // ---------- zadatek: 50% ceny rytuału ----------
  // Cena z listy rytuałów w sklepie (ta sama co w „Wystaw paragon”). Rytuał bez ceny: kwota wpisana ręcznie.
  const normSvc = (s) => String(s || '').toLowerCase().replace(/[®™©]/g, '').replace(/^[^:]{2,40}:\s+/, '').replace(/\s+/g, ' ').trim();
  function findRitual(list, service) {
    const n = normSvc(service);
    if (!n || Rules.isVoucher(service) || /^pakiet|voucher/.test(n)) return null;
    const rs = (list || []).filter((r) => !r.deposit && r.price > 0);
    const exact = rs.find((r) => normSvc(r.name) === n);
    if (exact) return exact;
    const near = rs.filter((r) => { const m = normSvc(r.name); return n.includes(m) || m.includes(n); }).sort((x, y) => y.name.length - x.name.length);
    return near[0] || null;
  }
  const halfOf = (price) => Math.round(price * 50) / 100;
  const amountTxt = (n) => (Math.round(n * 100) / 100).toFixed(2).replace('.', ',').replace(/,00$/, '');
  async function ritualsSafe() {
    if (!rituals) { try { rituals = await Api.ritualsList(); } catch (e) { return []; } }
    return rituals || [];
  }

  async function openDeposit(a) {
    if (!a) return;
    openSheet(`${bar('Zadatek wpłacono')}
      <p class="lead" style="margin-top:-8px">${esc(a.name)} · ${esc(smsWhen(a.day, a.visit_at))}${a.service ? ' · ' + esc(a.service) : ''}</p>
      <form class="panel" id="dpForm" style="gap:12px" novalidate>
        <div class="field"><label for="dpRitual">Rytuał (do wyliczenia 50%)</label><select class="input" id="dpRitual"><option value="">Ładuję cennik…</option></select></div>
        <div class="field"><label for="dpAmount">Wpłacony zadatek (zł)</label><input class="input" id="dpAmount" inputmode="decimal" autocomplete="off" placeholder="np. 100"></div>
        <p class="small" id="dpInfo" style="margin:0"></p>
        <p class="error" id="dpErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="dpSave">Zapisz wpłatę zadatku</button>
        <p class="small" style="margin:0">W dniu zabiegu przy tej wizycie w planie dnia pokaże się kwota zadatku, żebyś pomniejszyła paragon i opłatę.</p>
      </form>`);
    const sel = $('#dpRitual'), inp = $('#dpAmount'), info = $('#dpInfo');
    let touched = false;
    const list = (await ritualsSafe()).filter((r) => !r.deposit && r.price > 0);
    if (!sel.isConnected) return;
    const match = findRitual(list, a.service);
    sel.innerHTML = '<option value="">— inny / bez ceny: wpiszę kwotę —</option>' +
      list.map((r) => `<option value="${r.id}"${match && match.id === r.id ? ' selected' : ''}>${esc(r.name)} · ${zl(r.price)}</option>`).join('');
    const calc = () => {
      const r = list.find((x) => String(x.id) === sel.value);
      if (r && !touched) inp.value = amountTxt(halfOf(r.price));
      info.textContent = r ? '50% z ' + zl(r.price) + ' (' + r.name + ') = ' + zl(halfOf(r.price)) + '. Kwotę możesz poprawić.'
        : list.length ? 'Ten rytuał nie ma ceny w cenniku. Wpisz kwotę zadatku ręcznie.' : 'Nie udało się pobrać cennika. Wpisz kwotę zadatku ręcznie.';
    };
    sel.addEventListener('change', () => { touched = false; calc(); });
    inp.addEventListener('input', () => { touched = true; });
    calc();
    if (!match) inp.focus();
    $('#dpForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#dpErr'); err.hidden = true;
      const amount = toAmount(inp.value);
      if (!(amount >= 1 && amount <= 2000)) { err.textContent = 'Wpisz kwotę zadatku (od 1 do 2000 zł).'; err.hidden = false; return; }
      const btn = $('#dpSave'); btn.disabled = true;
      try {
        await Api.riskAlertDeposit(a.id, amount);
        loadRisks(); loadPlan();
        $('#dpForm').outerHTML = `<section class="panel panel--gold" style="gap:10px">
          <span class="eyebrow eyebrow--gold">Zapisane</span>
          <span class="strong" style="font-size:17px">Zadatek ${zl(amount)} · ${esc(a.name)}</span>
          <span class="small" style="color:var(--text-2)">Wpłata przez stronę (produkt „Zadatek za wizytę”): paragon wystawił już sklep, nic więcej nie trzeba. Wpłata BLIK-iem na telefon albo gotówką: wystaw paragon za zadatek.</span>
          <button class="btn btn--line" id="dpReceipt">Wystaw paragon za zadatek ${zl(amount)}</button>
          <button class="btn btn--ghost" id="dpClose">Gotowe</button>
        </section>`;
        $('#dpClose').addEventListener('click', closeSheet);
        $('#dpReceipt').addEventListener('click', () => openReceipt({ deposit: amount, name: a.name, phone: a.phone, card_id: a.card_id }));
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
  }

  // Zapamiętany zwrot do osoby (np. „Pani Iwonko”), żeby nie poprawiać go drugi raz
  const greetKey = (a) => 'zwrot:' + (a.card_id || risk_phone(a.phone));
  const risk_phone = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  const greetGet = (a) => { try { return localStorage.getItem(greetKey(a)) || ''; } catch (e) { return ''; } };
  const greetSet = (a, v) => { try { localStorage.setItem(greetKey(a), v); } catch (e) { /* bez pamięci */ } };

  function openRiskSms(a) {
    if (!a) return;
    const saved = greetGet(a);
    let pani = saved ? /^pani\b/i.test(saved) : guessPani(a.name), edited = false;
    const night = () => { const h = +new Date().toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Warsaw' }); return h >= 21 || h < 8; };
    const payMax = a.day && a.day > todayPL() ? a.day : todayPL();
    openSheet(`${bar('SMS o zadatku')}
      <p class="lead" style="margin-top:-8px">${esc(a.name)} · ${esc(smsWhen(a.day, a.visit_at))}</p>
      <form class="panel" id="rsForm" novalidate>
        <span class="eyebrow">Zwrot grzecznościowy</span>
        <div class="btn-row">
          <label class="check" style="flex:1"><input type="radio" name="rsForm" value="pani" ${pani ? 'checked' : ''}> <span>Pani</span></label>
          <label class="check" style="flex:1"><input type="radio" name="rsForm" value="pan" ${pani ? '' : 'checked'}> <span>Pan</span></label>
        </div>
        <div class="field"><label for="rsGreet">Jak się zwracam (po „Dzień dobry”)</label><input class="input" id="rsGreet" maxlength="40" value="${esc(saved || greetFor(a.name, pani))}"></div>
        <div class="field"><label for="rsExtra">Osobiste zdanie (nieobowiązkowe)</label><input class="input" id="rsExtra" maxlength="120" placeholder="np. Życzę szybkiego powrotu do zdrowia."></div>
        <div class="field"><label for="rsPay">Zadatek do</label><input class="input" id="rsPay" type="date" style="min-width:0;width:100%" min="${todayPL()}" max="${payMax}" value="${payByDefault(a.day)}"></div>
        <div class="field"><label for="rsText">Treść wiadomości (możesz ją zmienić)</label><textarea class="input" id="rsText" rows="14"></textarea></div>
        <span class="small" id="rsCount" style="margin-top:-6px"></span>
        <p class="error" id="rsNight" role="status" ${night() ? '' : 'hidden'} style="margin:0">Jest pora ciszy nocnej (21:00–8:00). Możesz też wysłać wiadomość rano.</p>
        <p class="error" id="rsErr" role="alert" hidden></p>
        ${a.phone ? `<a class="btn btn--gold" id="rsPhone" href="#">Wyślij z mojego telefonu</a>
        <p class="small" style="margin:0">Otworzy się SMS w Twoim telefonie z gotową treścią, z polskimi literami, na numer <b>${esc(a.phone)}</b>.</p>` : '<p class="small" style="margin:0">Brak numeru telefonu tej osoby.</p>'}
        <button class="btn btn--ghost btn--sm" type="submit" id="rsSend" ${a.phone ? '' : 'disabled'}>${VIA_PHONE ? 'Wyślij automatycznie z numeru studia' : 'Wyślij przez bramkę SMS (TwojeCialo)'}</button>
        <p class="small" id="rsGate" style="margin:0"></p>
      </form>`);
    const ta = $('#rsText');
    const count = () => {
      const t = ta.value.trim(), n = t.length;
      $('#rsCount').textContent = n + ' znaków';
      const ph = $('#rsPhone');
      if (ph) ph.setAttribute('href', 'sms:' + a.phone.replace(/[^\d+]/g, '') + '?&body=' + encodeURIComponent(t));
      const tooLong = n > SMS_MAX;
      $('#rsSend').disabled = !a.phone || tooLong;
      $('#rsGate').textContent = VIA_PHONE
        ? (tooLong
          ? 'Automatycznie da się wysłać najwyżej ' + SMS_MAX + ' znaków, więc ta dłuższa wiadomość idzie z Twojego telefonu.'
          : 'Telefon studia wyśle ' + smsParts(t) + ' ' + UI.plural(smsParts(t), 'część', 'części', 'części') + ' SMS z numeru ' + CFG.PHONE + ', z polskimi literami, dopiero gdy potwierdzisz.')
        : (tooLong
          ? 'Przez bramkę SMS da się wysłać najwyżej ' + SMS_MAX + ' znaków (bez polskich liter), więc ta dłuższa wiadomość idzie z Twojego telefonu.'
          : 'Bramka wyśle ' + smsParts(t) + ' ' + UI.plural(smsParts(t), 'SMS', 'SMS-y', 'SMS-ów') + ' z nazwy TwojeCialo, bez polskich liter, dopiero gdy potwierdzisz.');
    };
    const opts = () => ({ greet: $('#rsGreet').value.trim(), extra: $('#rsExtra').value, payBy: $('#rsPay').value });
    const fill = () => { ta.value = riskSms(a, pani, opts()); count(); };
    fill();
    ta.addEventListener('input', () => { edited = true; count(); });
    const refill = async () => {
      if (edited && !(await UI.ask('Ułożyć treść od nowa? Twoje ręczne zmiany w treści zostaną zastąpione.', 'Ułóż od nowa'))) return false;
      edited = false; fill(); return true;
    };
    ['rsGreet', 'rsExtra', 'rsPay'].forEach((id) => $('#' + id).addEventListener('change', refill));
    $('#rsGreet').addEventListener('input', () => { if (!edited) fill(); });
    $('#rsExtra').addEventListener('input', () => { if (!edited) fill(); });
    sheetIn.querySelectorAll('input[name="rsForm"]').forEach((r) => r.addEventListener('change', async () => {
      const next = r.value === 'pani';
      if (next === pani) return;
      const prev = pani; pani = next;
      $('#rsGreet').value = greetFor(a.name, pani);
      if (!(await refill())) {
        pani = prev; $('#rsGreet').value = greetFor(a.name, pani);
        sheetIn.querySelector('input[name="rsForm"][value="' + (pani ? 'pani' : 'pan') + '"]').checked = true;
      }
    }));
    const remember = () => { const g = $('#rsGreet').value.trim(); if (g && g !== greetFor(a.name, pani)) greetSet(a, g); };
    const ph = $('#rsPhone');
    if (ph) ph.addEventListener('click', async (e) => {
      if (!(await UI.ask('Otworzę SMS w Twoim telefonie z gotową treścią. Gdy go wyślesz, kliknij przy ostrzeżeniu „SMS wysłano”.', 'Otwórz'))) { e.preventDefault(); return; }
      remember();
      setTimeout(() => { closeSheet(); loadRisks(); }, 300);
    });
    $('#rsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      const err = $('#rsErr'); err.hidden = true;
      if (text.length < 10) { err.textContent = 'Wpisz treść SMS-a.'; err.hidden = false; return; }
      if (text.length > SMS_MAX) { err.textContent = 'Ta wiadomość jest za długa do automatycznej wysyłki. Wyślij ją ze swojego telefonu.'; err.hidden = false; return; }
      if (!(await UI.ask('Wysłać ten SMS do: ' + a.name + ' (' + a.phone + ')?', 'Wyślij'))) return;
      const btn = $('#rsSend'); btn.disabled = true;
      try {
        const r = await Api.riskAlertSms(a.id, text);
        remember();
        closeSheet(); loadRisks();
        toast(r && r.demo ? 'Tryb pokazowy: SMS nie został naprawdę wysłany.' : 'SMS wysłany do: ' + a.name + '.');
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
  }

  async function loadGaps() {
    const box = $('#gaps');
    try { gaps = await Api.gapList(); } catch (e) { gaps = []; } // baza jeszcze bez wolnych terminów
    try { forecast = await Api.gapForecast(GAP_DAYS); } catch (e) { forecast = null; } // baza jeszcze bez wolne-terminy-recznie.sql
    if (!box) return;
    const rest = gaps.filter((g) => g.status !== 'ask');
    const live = rest.some((g) => g.status === 'open' || g.status === 'pending');
    const taken = (g) => (g.taken || []).map((t) => `<span class="small" style="color:var(--text)">✓ ${esc(t.name)} · ${esc(hhmm(t.start_at))}${t.service ? ' · ' + esc(t.service) : ''} · <span class="gold">${t.bonus ? 'dodatkowa pieczątka dopisana' : '+1 pieczątka po wizycie'}</span></span>`).join('');
    const dayRow = (f, i) => {
      const free = f.windows.filter((w) => !w.sent), sent = f.windows.filter((w) => w.sent);
      const why = f.state === 'closed' ? 'nieczynne' : f.state === 'off' ? 'dzień wolny' : f.state === 'unknown' ? 'godziny pracy nieustawione' : !f.windows.length ? 'brak wolnych godzin' : '';
      return `<div style="display:flex;flex-direction:column;gap:6px${i ? ';padding-top:10px;border-top:1px solid var(--line-soft)' : ''}">
        <div class="row" style="align-items:baseline;gap:8px"><span class="strong">${esc(bigDay(f.day))}</span><span class="small">${f.state === 'open' && f.hours ? esc(f.hours[0] + '–' + f.hours[1]) + ' · ' + f.visits + ' ' + UI.plural(f.visits, 'wizyta', 'wizyty', 'wizyt') : ''}</span></div>
        ${why ? `<span class="small">${esc(why)}</span>` : ''}
        ${free.length ? `<span class="gold" style="font-size:16px">${esc(free.map(range).join(', '))}</span>` : ''}
        ${sent.length ? `<span class="small">Oferta już wyszła: ${esc(sent.map(range).join(', '))}</span>` : ''}
        ${free.length ? `<button class="btn btn--line btn--sm" data-gap-day="${esc(f.day)}" style="align-self:flex-start">Wyślij ofertę klientkom</button>` : ''}
      </div>`;
    };
    box.innerHTML = `
      ${forecast ? `<details class="panel panel--gold" id="gapFc" style="padding:14px 16px;gap:10px"${gapOpen || location.hash === '#wolne' ? ' open' : ''}>
        <summary class="eyebrow eyebrow--gold" style="cursor:pointer">Wolne godziny · dziś i ${GAP_DAYS} kolejnych dni${forecast.some((f) => f.windows.some((w) => !w.sent)) ? ' · są wolne' : ''}</summary>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">${forecast.map(dayRow).join('')}</div>
        <div id="gapAuto"></div>
        <div id="reviewStampBox"></div>
        <p class="small" style="margin:10px 0 0">Liczę z planu dnia, godzin pracy i dni wolnych. Oferta o wolnych godzinach wychodzi tylko wtedy, gdy ją wyślesz. Po odwołaniu wizyty oferta wychodzi sama, ale między 21:00 a 8:00 czeka do rana. SMS idzie tylko na polskie numery.</p>
      </details>` : ''}
      ${rest.length ? `<details class="panel" style="padding:14px 16px;gap:8px"${live ? ' open' : ''}>
        <summary class="eyebrow" style="cursor:pointer">Wysłane oferty · ostatnie 7 dni: ${rest.length}</summary>
        <div style="display:flex;flex-direction:column;gap:2px;margin-top:8px">${rest.map((g) => `<div style="display:flex;flex-direction:column;gap:3px;padding:10px 0;border-bottom:1px solid var(--line-soft)">
          <span>${esc(dateLabel(g.day))}, ${esc(range(g))} <span class="tag">${g.kind === 'cancel' ? 'po odwołaniu' : 'wolne godziny'}</span></span>
          <span class="small">${g.info && (g.kind === 'cancel' || /ręcznie/.test(g.info)) ? esc(g.info) + ' · ' : ''}${esc(GAP_STATUS[g.status] || g.status)}${g.sent_at ? ' · push: ' + (g.push_n || 0) + ', SMS: ' + (g.sms_n || 0) : ''}</span>
          ${taken(g)}
          ${g.status === 'open' ? `<button class="btn btn--line btn--sm" data-gap-sms="${esc(String(g.id))}" style="align-self:flex-start;margin-top:4px">SMS z mojego telefonu</button>` : ''}
        </div>`).join('')}</div>
      </details>` : ''}`;
    const fc = $('#gapFc');
    if (fc) fc.addEventListener('toggle', () => { gapOpen = fc.open; }); // zwinięte, dopóki sama nie rozwiniesz
    box.querySelectorAll('[data-gap-day]').forEach((b) => b.addEventListener('click', () => openGapSend(forecast.find((f) => f.day === b.dataset.gapDay))));
    box.querySelectorAll('[data-gap-sms]').forEach((b) => b.addEventListener('click', () => openGapPhone(b.dataset.gapSms)));
    loadGapAuto();
    loadReviewStamp();
    if (location.hash === '#wolne') { history.replaceState(null, '', location.pathname); box.scrollIntoView({ block: 'start' }); }
  }

  // wysyłka oferty na wybrany dzień: które godziny i jak (push, SMS, oba)
  function openGapSend(f) {
    if (!f) return;
    const free = f.windows.filter((w) => !w.sent);
    const picked = new Set(free.map((w, i) => i));
    const count = () => gapChannel === 'push' ? f.push_n : gapChannel === 'sms' ? f.sms_n : f.any_n;
    openSheet(`${bar('Wyślij wolny termin')}
      <p class="lead" style="margin-top:-8px">${esc(bigDay(f.day))}. Zaznacz godziny, które chcesz zaproponować.</p>
      <div class="picks" id="gsWins">${free.map((w, i) => `<button type="button" class="pick" role="checkbox" aria-checked="true" data-w="${i}">
        <span><span class="pick__name">${esc(range(w))}</span><span class="pick__meta">${esc(gapLen(w))}</span></span><span class="pick__price" aria-hidden="true">✓</span></button>`).join('')}</div>
      <span class="eyebrow" style="margin-top:6px">Jak wysłać</span>
      <div class="tabs tabs--small tabs--three" role="radiogroup" aria-label="Jak wysłać">${Object.keys(CHANNEL).map((k) => `<button role="radio" data-ch="${k}" aria-selected="${k === gapChannel}">${esc(CHANNEL[k])}</button>`).join('')}</div>
      <p class="small" id="gsInfo" style="margin:0"></p>
      <p class="error" id="gsErr" role="alert" hidden></p>
      <button class="btn btn--gold" id="gsSend">Wyślij</button>`);
    const upd = () => {
      const n = count();
      $('#gsInfo').innerHTML = `Push: ${f.push_n} ${UI.plural(f.push_n, 'klientka', 'klientki', 'klientek')} z aplikacją. SMS: ${f.sms_n} ${UI.plural(f.sms_n, 'klientka', 'klientki', 'klientek')} (najwyżej 2 SMS-y w tygodniu na klientkę). Tylko klientki ze zgodą na powiadomienia i bez wizyty tego dnia. Kto pierwsza stuknie „Biorę”, ta ma termin i dodatkową pieczątkę.`;
      const b = $('#gsSend');
      b.textContent = picked.size ? 'Wyślij do ' + n + ' ' + UI.plural(n, 'klientki', 'klientek', 'klientek') : 'Zaznacz godzinę';
      b.disabled = !picked.size || !n;
    };
    sheetIn.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.w;
      if (picked.has(i)) picked.delete(i); else picked.add(i);
      b.setAttribute('aria-checked', String(picked.has(i)));
      b.querySelector('.pick__price').textContent = picked.has(i) ? '✓' : '';
      upd();
    }));
    sheetIn.querySelectorAll('[data-ch]').forEach((b) => b.addEventListener('click', () => {
      gapChannel = b.dataset.ch;
      sheetIn.querySelectorAll('[data-ch]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      upd();
    }));
    $('#gsSend').addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const r = await Api.gapSendNow(f.day, free.filter((w, i) => picked.has(i)).map((w) => ({ start_at: w.start_at, end_at: w.end_at })), gapChannel);
        toast('Oferta wysłana do ' + r.sent + ' ' + UI.plural(r.sent, 'klientki', 'klientek', 'klientek') + ' (push: ' + r.push + ', SMS: ' + r.sms + ').');
        closeSheet(); loadGaps();
      } catch (ex) { const el = $('#gsErr'); el.textContent = ex.message; el.hidden = false; btn.disabled = false; }
    });
    upd();
  }
  // Po odwołaniu: SMS automatycznie (telefon studia albo SMSPLANET) albo tylko push (SMS-y z mojego telefonu)
  async function loadGapAuto() {
    const box = $('#gapAuto');
    if (!box) return;
    let on;
    try { on = await Api.gapSmsAutoGet(); } catch (e) { box.innerHTML = ''; return; } // baza jeszcze bez sms-z-telefonu.sql
    box.innerHTML = `<div style="display:flex;flex-direction:column;gap:6px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line-soft)">
      <span class="eyebrow">SMS po odwołaniu wizyty</span>
      <div class="tabs tabs--small" role="radiogroup" aria-label="SMS po odwołaniu wizyty">
        <button role="radio" data-auto="1" aria-selected="${on}">${VIA_PHONE ? 'Sam (z numeru studia)' : 'Sam (SMSPLANET)'}</button>
        <button role="radio" data-auto="0" aria-selected="${!on}">Z mojego telefonu</button>
      </div>
      <span class="small">${on ? (VIA_PHONE ? 'Push i SMS wychodzą same, SMS-y z karty SIM telefonu studia.' : 'Push i SMS wychodzą same, SMS-y z kredytów SMSPLANET.') : 'Sam wychodzi tylko push. SMS-y wyślesz z telefonu: „SMS z mojego telefonu” przy wysłanej ofercie.'}</span>
    </div>`;
    box.querySelectorAll('[data-auto]').forEach((b) => b.addEventListener('click', async () => {
      try { await Api.gapSmsAutoSet(b.dataset.auto === '1'); loadGapAuto(); } catch (e) { toast(e.message); }
    }));
  }

  // Pieczątka za opinię w Google (test z włącznikiem)
  async function loadReviewStamp() {
    const box = $('#reviewStampBox');
    if (!box) return;
    let on;
    try { on = await Api.reviewStampGet(); } catch (e) { box.innerHTML = ''; return; } // baza jeszcze bez opinie-google.sql
    box.innerHTML = `<div style="display:flex;flex-direction:column;gap:6px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line-soft)">
      <span class="eyebrow">Pieczątka za opinię w Google</span>
      <div class="tabs tabs--small" role="radiogroup" aria-label="Pieczątka za opinię w Google">
        <button role="radio" data-rs="1" aria-selected="${on}">Włączona</button>
        <button role="radio" data-rs="0" aria-selected="${!on}">Wyłączona</button>
      </div>
      <span class="small">${on ? 'Klientka dostaje +1 pieczątkę raz, gdy oznaczy na karcie „Już wystawiłam opinię” (albo Ty w panelu).' : 'Prośby o opinię wychodzą dalej, ale bez pieczątki.'}</span>
    </div>`;
    box.querySelectorAll('[data-rs]').forEach((b) => b.addEventListener('click', async () => {
      try { await Api.reviewStampSet(b.dataset.rs === '1'); loadReviewStamp(); } catch (e) { toast(e.message); }
    }));
  }

  // SMS-y z mojego telefonu: przy każdej klientce link sms: z gotowym numerem i treścią
  async function openGapPhone(offerId) {
    let r;
    try { r = await Api.gapSmsRecipients(offerId); } catch (e) { toast(e.message); return; }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    const href = (tel) => 'sms:' + tel + (ios ? '&' : '?') + 'body=' + encodeURIComponent(r.msg || '');
    const left = () => r.list.filter((c) => !c.done).length;
    const row = (c) => `<div class="list-row" style="gap:12px${c.done ? ';opacity:.55' : ''}" data-row="${esc(c.card_id)}">
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0"><span class="strong">${esc(c.name)}</span><span class="small">${esc(c.phone)}</span></div>
        ${c.done ? '<span class="small gold" style="flex:0 0 auto">✓ wysłany</span>' : `<a class="btn btn--gold btn--sm" style="flex:0 0 auto;width:auto" href="${esc(href(c.tel))}" data-sms="${esc(c.card_id)}">SMS</a>`}
      </div>`;
    const paint = () => {
      $('#gpLeft').textContent = r.list.length ? 'Zostało ' + left() + ' z ' + r.list.length + '.' : '';
      $('#gpList').innerHTML = r.list.length ? r.list.map(row).join('') : '<p class="small" style="margin:0">Brak klientek ze zgodą na SMS i polskim numerem.</p>';
      sheetIn.querySelectorAll('[data-sms]').forEach((a) => a.addEventListener('click', () => {
        const c = r.list.find((x) => x.card_id === a.dataset.sms);
        // najpierw otwiera się aplikacja SMS, a panel odhacza klientkę w tle
        setTimeout(async () => { try { await Api.gapSmsMark(offerId, c.card_id); c.done = true; paint(); } catch (e) { toast(e.message); } }, 300);
      }));
    };
    openSheet(`${bar('SMS z mojego telefonu')}
      ${r.msg ? `<p class="lead" style="margin-top:-8px">Stuknij „SMS”. Otworzy się Twoja aplikacja do wiadomości z gotowym numerem i treścią, wystarczy „Wyślij”. Potem wróć tutaj do kolejnej klientki.</p>
      <div class="hint">${esc(r.msg)}</div>
      <p class="small" id="gpLeft" style="margin:0"></p>
      <div class="panel panel--tight" id="gpList"></div>
      <p class="small" style="margin:0">Każda klientka dostaje osobnego SMS-a, nikt nie widzi cudzych numerów. Tylko klientki ze zgodą, z polskim numerem i bez wizyty tego dnia.</p>`
      : '<p class="lead" style="margin-top:-8px">Ten termin jest już zajęty albo minął, więc nie ma czego wysyłać.</p><p id="gpLeft" hidden></p><div id="gpList" hidden></div>'}`);
    if (r.msg) paint();
  }

  // „do 3 h” – ile czasu jest w oknie
  function gapLen(w) {
    const m = Math.round((new Date(w.end_at) - new Date(w.start_at)) / 6e4);
    return m >= 60 ? (m % 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m / 60 + ' h') + ' wolnego' : m + ' min wolnego';
  }

  // ---------- dni wolne studia (prośby o termin i wolne terminy je omijają) ----------
  let absences = [];
  const absTime = (a) => a.time_from ? a.time_from + '–' + a.time_to : 'cały dzień';
  const absDays = (a) => {
    const short = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' });
    return a.day_from === a.day_to ? short(a.day_from) : short(a.day_from) + ' – ' + short(a.day_to);
  };
  // „wolne” / „wolne 12:00–15:00” dla dnia planu, null = dzień pracy
  const absenceNote = (d) => {
    const a = absences.find((x) => x.day_from <= d && d <= x.day_to);
    return a ? 'wolne' + (a.time_from ? ' ' + absTime(a) : '') : null;
  };
  const offBanner = (txt) => `<div class="panel panel--gold" style="padding:12px 16px;margin-bottom:8px"><span class="small" style="color:var(--text)">Masz ${esc(txt === 'wolne' ? 'ten dzień wolny' : txt)}. Klientki nie mogą prosić o termin w tym czasie.</span></div>`;
  const clashText = (c) => dateLabel(c.day) + (c.start_at ? ', ' + hhmm(c.start_at) : '') + ' · ' + c.name + (c.service ? ' · ' + c.service : '') + (c.booksy ? ' (Booksy)' : '');
  async function loadAbsences() {
    try { absences = await Api.absenceList(); } catch (e) { absences = []; } // baza jeszcze bez dni wolnych
    const box = $('#absences');
    if (!box) return;
    box.innerHTML = absences.length ? `<div class="panel panel--tight">${absences.map((a) => `<div class="list-row" style="align-items:flex-start;gap:12px">
        <div style="display:flex;flex-direction:column;gap:4px;min-width:0">
          <span class="strong">${esc(absDays(a))}</span>
          <span class="small">${esc(absTime(a))}${a.note ? ' · ' + esc(a.note) : ''}</span>
          ${(a.clashes || []).length ? `<span class="small gold" style="white-space:normal">W planie ${a.clashes.length === 1 ? 'jest wizyta' : 'są wizyty'} w tym czasie:</span>${a.clashes.map((c) => `<span class="small gold" style="white-space:normal">${esc(clashText(c))}</span>`).join('')}` : ''}
        </div>
        <button class="btn btn--ghost btn--sm" data-abs-del="${a.id}" style="flex:0 0 auto;width:auto">Usuń</button>
      </div>`).join('')}</div>` : '<p class="small" style="margin:0">Nie masz zaplanowanych dni wolnych. Dodaj urlop albo wolne godziny, a aplikacja nie przyjmie na nie próśb o termin i nie zaproponuje ich klientkom.</p>';
    box.querySelectorAll('[data-abs-del]').forEach((b) => b.addEventListener('click', async () => {
      const a = absences.find((x) => String(x.id) === b.dataset.absDel);
      if (!(await UI.ask('Usunąć dzień wolny: ' + absDays(a) + ' (' + absTime(a) + ')? Klientki znów będą mogły prosić o termin w tym czasie.', 'Usuń'))) return;
      try { await Api.absenceDelete(a.id); toast('Dzień wolny usunięty.'); await loadAbsences(); loadPlan(); } catch (e) { fail(e); }
    }));
  }
  function openAbsenceAdd() {
    openSheet(`${bar('Dzień wolny')}
      <p class="lead" style="margin-top:-8px">W tym czasie klientka nie wyśle prośby o termin (zobaczy, że studio jest nieczynne, i najbliższe wolne dni), a oferty wolnych terminów go ominą.</p>
      <form class="panel" id="absForm" novalidate>
        <div class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
          <div class="field"><label for="absFrom">Od</label><input class="input" id="absFrom" style="min-width:0;width:100%" type="date" min="${Rules.dayPL(0)}" value="${Rules.dayPL(1)}"></div>
          <div class="field"><label for="absTo">Do (włącznie)</label><input class="input" id="absTo" style="min-width:0;width:100%" type="date" min="${Rules.dayPL(0)}" value="${Rules.dayPL(1)}"></div>
        </div>
        <label class="check"><input type="checkbox" id="absPart"> <span>Tylko kilka godzin (jeden dzień)</span></label>
        <div class="split" id="absHours" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)" hidden>
          <div class="field"><label for="absTf">Od godziny</label><input class="input" id="absTf" style="min-width:0;width:100%" type="time" step="900" value="12:00"></div>
          <div class="field"><label for="absTt">Do godziny</label><input class="input" id="absTt" style="min-width:0;width:100%" type="time" step="900" value="15:00"></div>
        </div>
        <div class="field"><label for="absNote">Notatka (widzisz tylko Ty)</label><input class="input" id="absNote" maxlength="80" placeholder="np. urlop, szkolenie, lekarz" autocomplete="off"></div>
        <p class="small" style="margin:0">Klientki nie widzą powodu, tylko to, że studio jest nieczynne. <b>Zablokuj ten czas także w Booksy</b>, bo tam aplikacja nie sięga.</p>
        <p class="error" id="absErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="absSave">Zapisz dzień wolny</button>
      </form>`);
    const from = $('#absFrom'), to = $('#absTo'), partBox = $('#absPart');
    from.addEventListener('change', () => { if (!to.value || to.value < from.value || partBox.checked) to.value = from.value; });
    partBox.addEventListener('change', () => { $('#absHours').hidden = !partBox.checked; to.disabled = partBox.checked; if (partBox.checked) to.value = from.value; });
    $('#absForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const part = partBox.checked, btn = $('#absSave');
      btn.disabled = true;
      try {
        const r = await Api.absenceAdd({ from: from.value, to: part ? from.value : to.value, timeFrom: part ? $('#absTf').value : null, timeTo: part ? $('#absTt').value : null, note: $('#absNote').value });
        await loadAbsences();
        if (!r.clashes || !r.clashes.length) { toast('Dzień wolny zapisany.'); closeSheet(); return; }
        openSheet(`${bar('Wizyty w czasie wolnego')}
          <p class="lead" style="margin-top:-8px">Dzień wolny zapisany. W planie ${r.clashes.length === 1 ? 'jest wizyta' : 'są wizyty'} w tym czasie. ${r.clashes.length === 1 ? 'Przełóż ją albo odwołaj, bo aplikacja jej nie rusza sama.' : 'Przełóż je albo odwołaj, bo aplikacja ich nie rusza sama.'}</p>
          <div class="panel panel--tight">${r.clashes.map((c) => `<div class="list-row"><span style="white-space:normal;min-width:0">${esc(clashText(c))}</span></div>`).join('')}</div>
          <p class="small">Wizyty z Booksy zmienisz w Booksy. Pozostałe usuniesz z planu krzyżykiem „×” i umówisz z klientką nowy termin.</p>
          <button class="btn btn--gold" data-close>Rozumiem</button>`);
      } catch (ex) { const el = $('#absErr'); el.textContent = ex.message; el.hidden = false; btn.disabled = false; }
    });
  }

  // ---------- prośby o termin (klientki bez Booksy) ----------
  const PART = { any: 'dowolna pora', morning: 'rano (do 12:00)', midday: 'w południe (12–16)', evening: 'po 16:00' };
  const REQ_STATUS = { confirmed: 'potwierdzona', declined: 'nie pasowało', cancelled: 'anulowana przez klientkę' };
  let requests = [];
  async function loadRequests() {
    const box = $('#reqs');
    try { requests = await Api.requestsList(); } catch (e) { requests = []; } // baza jeszcze bez próśb o termin
    if (!box) return;
    const open = requests.filter((r) => r.status === 'new' || r.status === 'suggested');
    const done = requests.filter((r) => r.status !== 'new' && r.status !== 'suggested');
    if (!requests.length) { box.innerHTML = ''; return; }
    const when = (r) => dateLabel(r.pref_day) + ', ' + (r.pref_time ? 'ok. ' + r.pref_time : PART[r.pref_part]);
    const tel = (r) => r.phone.replace(/[^\d+]/g, '');
    box.innerHTML = `
      ${open.length ? `<div class="panel panel--gold" style="padding:14px 16px;gap:10px">
        <span class="eyebrow eyebrow--gold">${open.length === 1 ? 'Nowa prośba o termin' : 'Prośby o termin: ' + open.length}</span>
        ${open.map((r, i) => `<div style="display:flex;flex-direction:column;gap:4px${i ? ';padding-top:10px;border-top:1px solid var(--line-soft)' : ''}">
          <button class="linkbtn" style="text-align:left;text-decoration:none;color:var(--text);font-weight:600" data-open="${esc(r.card_id)}">${esc(r.name)} <span class="small">· ${r.stamps}/10</span>${r.move_of ? ' <span class="tag">przełożenie</span>' : ''}${r.status === 'suggested' ? ' <span class="tag">czeka na wybór klientki</span>' : r.conflict ? ' <span class="tag tag--solid">konflikt</span>' : ''}</button>
          ${r.move_from ? `<span class="small" style="color:var(--text-2)">Obecny termin: ${esc(dateLabel(r.move_from.day) + (r.move_from.start_at ? ', ' + hhmm(r.move_from.start_at) : ''))}. Zniknie z planu po potwierdzeniu nowego.</span>` : ''}
          <span class="strong gold">${esc(when(r))}</span>
          ${r.conflict ? `<span class="small" style="color:var(--text)">${esc(r.conflict)}</span>` : ''}
          ${r.status === 'suggested' ? `<span class="small" style="color:var(--text-2)">Zaproponowałam: ${esc((r.suggestions || []).map((iso) => dateLabel(dayOf(iso)) + ' ' + hhmm(iso)).join(' · '))}</span>` : ''}
          <span class="small" style="color:var(--text-2)">${esc(r.service || 'rytuał do ustalenia')}${voucherTag(r.voucher)} · ${esc(r.phone)} · wysłana ${esc(UI.fmtShort(r.created_at))}</span>
          ${r.message ? `<span class="small" style="color:var(--text);font-style:italic">„${esc(r.message)}”</span>` : ''}
          <div class="btn-row" style="margin-top:4px">
            <a class="btn btn--line btn--sm" href="tel:${esc(tel(r))}">Zadzwoń</a>
            <a class="btn btn--line btn--sm" href="${esc(reqSms(r))}">SMS</a>
          </div>
          <div class="btn-row">
            <button class="btn btn--gold btn--sm" data-req-ok="${r.id}">Potwierdź termin</button>
            <button class="btn btn--ghost btn--sm" data-req-no="${r.id}">Nie pasuje</button>
          </div>
        </div>`).join('')}
      </div>` : ''}
      ${done.length ? `<details class="panel" style="padding:14px 16px;gap:8px">
        <summary class="eyebrow" style="cursor:pointer">Prośby o termin · załatwione (14 dni): ${done.length}</summary>
        <div style="display:flex;flex-direction:column;gap:2px;margin-top:8px">${done.map((r) => `<button class="list-row" data-open="${esc(r.card_id)}" style="width:100%;background:none;border:none;border-bottom:1px solid var(--line-soft);color:inherit;text-align:left;padding:10px 0;flex-direction:column;align-items:flex-start;gap:2px"><span>${esc(r.name)}</span><span class="small">${r.status === 'confirmed' || r.confirmed_at ? esc(dateLabel(dayOf(r.confirmed_at)) + ', ' + hhmm(r.confirmed_at)) : esc(when(r))} · ${esc(r.status === 'cancelled' && r.reply ? r.reply.toLowerCase() : (r.move_of && r.status === 'confirmed' ? 'przełożona' : REQ_STATUS[r.status]))}</span></button>`).join('')}</div>
      </details>` : ''}`;
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open)));
    box.querySelectorAll('[data-req-ok]').forEach((b) => b.addEventListener('click', () => openConfirm(requests.find((r) => r.id === +b.dataset.reqOk))));
    box.querySelectorAll('[data-req-no]').forEach((b) => b.addEventListener('click', () => openDecline(requests.find((r) => r.id === +b.dataset.reqNo))));
    if (location.hash === '#prosby' && open.length) { history.replaceState(null, '', location.pathname); box.scrollIntoView({ block: 'start' }); }
  }
  const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Warsaw' });
  const hhmm = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
  function reqSms(r) {
    const text = 'Dzień dobry, ' + r.name.split(' ')[0] + '! Dziękuję za prośbę o termin w studiu ' + CFG.STUDIO_NAME +
      (r.service ? ' (' + r.service + ')' : '') + '. ';
    return 'sms:' + r.phone.replace(/[^\d+]/g, '') + '?&body=' + encodeURIComponent(text);
  }

  // lista rytuałów podzielona na sekcje (CFG.SERVICE_GROUPS), jak w Wolnym Okienku
  function serviceOptions(sel, withVouchers, withPackages = false) {
    const opt = (x) => `<option${x === sel ? ' selected' : ''}>${esc(x)}</option>`;
    const vouchers = withVouchers && (CFG.VOUCHERS || []).length ? `<optgroup label="Vouchery (już opłacone)">${CFG.VOUCHERS.map(opt).join('')}</optgroup>` : '';
    const packages = CFG.PACKAGE_VISIT_SERVICES || [];
    const packageOptions = withPackages && packages.length ? `<optgroup label="Wizyty z pakietu">${packages.map(opt).join('')}</optgroup>` : '';
    const groups = (CFG.SERVICE_GROUPS || []).map((g) => ({ title: g.title, items: g.items.filter((x) => CFG.SERVICES.includes(x)) }));
    const used = new Set(groups.flatMap((g) => g.items));
    const rest = CFG.SERVICES.filter((x) => !used.has(x));
    if (!groups.length) return packageOptions + rest.map(opt).join('') + vouchers;
    if (rest.length) groups.push({ title: 'Pozostałe', items: rest });
    return packageOptions + groups.filter((g) => g.items.length).map((g) => `<optgroup label="${esc(g.title)}">${g.items.map(opt).join('')}</optgroup>`).join('') + vouchers;
  }

  // ---------- voucher przy wizycie: kod (elektroniczny) albo papierowy ----------
  // pole pokazuje się po wybraniu rytuału z sekcji „Vouchery”; v = obecny voucher wizyty ({code, paper}) albo null
  function voucherBox(id, v) {
    const paper = !!(v && v.paper);
    return `<div class="panel panel--gold" id="${id}" hidden style="padding:12px 14px;gap:8px">
      <span class="eyebrow eyebrow--gold">Voucher · rytuał już opłacony</span>
      <div class="chips" role="radiogroup" aria-label="Rodzaj vouchera" style="flex-wrap:wrap">
        <button type="button" class="pick" role="radio" data-vkind="code" aria-checked="${!paper}" style="min-height:44px;padding:8px 12px;flex:1 1 45%">Elektroniczny (kod)</button>
        <button type="button" class="pick" role="radio" data-vkind="paper" aria-checked="${paper}" style="min-height:44px;padding:8px 12px;flex:1 1 45%">Papierowy</button>
      </div>
      <div class="field" data-vcode-wrap ${paper ? 'hidden' : ''}><label for="${id}Code">Kod z vouchera</label><input class="input" id="${id}Code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="np. TC-7KX29Q" value="${esc((v && v.code) || '')}" style="text-transform:uppercase"></div>
      <span class="small" data-vpaper-note ${paper ? '' : 'hidden'} style="color:var(--text-2)">Bez kodu. Sprawdź voucher na swojej liście i wykreśl go po wizycie.</span>
      <span class="small" data-vcode-note ${paper ? 'hidden' : ''} style="color:var(--text-2)">Aplikacja nie pozwoli użyć tego samego kodu drugi raz.</span>
    </div>`;
  }
  // podpina pole vouchera pod listę rytuałów; zwraca funkcję z wyborem: null (nie voucher) albo {code, paper}
  function bindVoucherBox(id, svcSel, svcGet) {
    const box = $('#' + id), sel = $(svcSel), svc = svcGet || (() => sel.value);
    let kind = box.querySelector('[data-vkind="paper"]').getAttribute('aria-checked') === 'true' ? 'paper' : 'code';
    const sync = () => {
      box.hidden = !Rules.isVoucher(svc());
      box.querySelectorAll('[data-vkind]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.vkind === kind)));
      box.querySelector('[data-vcode-wrap]').hidden = kind !== 'code';
      box.querySelector('[data-vcode-note]').hidden = kind !== 'code';
      box.querySelector('[data-vpaper-note]').hidden = kind !== 'paper';
    };
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-vkind]'); if (!b) return; kind = b.dataset.vkind; sync(); if (kind === 'code') $('#' + id + 'Code').focus(); });
    sel.addEventListener('change', sync);
    sync();
    return () => {
      if (!Rules.isVoucher(svc())) return null;
      const code = Rules.voucherCode($('#' + id + 'Code').value);
      if (kind === 'code' && !code) throw new Error('Wpisz kod z vouchera albo zaznacz „Papierowy”.');
      return kind === 'paper' ? { code: null, paper: true } : { code, paper: false };
    };
  }
  const voucherTag = (v) => !v ? '' : ' <span class="tag tag--solid">' + (v.paper ? 'voucher papierowy' : 'voucher ' + esc(v.code)) + '</span>';

  // potwierdzenie: dzień i godzina trafiają do planu dnia, klientka dostaje powiadomienie
  function openConfirm(r) {
    const services = serviceOptions(r.service, true, true);
    openSheet(`${bar('Potwierdź termin')}
      <p class="lead" style="margin-top:-8px">${esc(r.name)} prosi o: ${esc(dateLabel(r.pref_day))}, ${esc(r.pref_time ? 'ok. ' + r.pref_time : PART[r.pref_part])}.</p>
      <form class="panel" id="okForm">
        <div class="split">
          <div class="field"><label for="okDay">Dzień</label><input class="input" id="okDay" type="date" min="${Rules.dayPL(0)}" max="${Rules.dayPL(60)}" value="${esc(r.pref_day < Rules.dayPL(0) ? Rules.dayPL(0) : r.pref_day)}"></div>
          <div class="field"><label for="okTime">Godzina</label><input class="input" id="okTime" type="time" step="900" value="${esc(r.pref_time || '')}" required></div>
        </div>
        <div class="field"><label for="okSvc">Rytuał</label><select class="input" id="okSvc"><option value="">${esc(r.service || 'do ustalenia')}</option>${services}</select></div>
        ${r.voucher ? `<p class="small gold" style="margin:0">Voucher od klientki: ${r.voucher.paper ? 'papierowy (sprawdź na swojej liście)' : 'kod ' + esc(r.voucher.code)}. Po potwierdzeniu będzie przy wizycie w planie.</p>` : Rules.isVoucher(r.service) ? '<p class="small gold" style="margin:0">Klientka wybrała voucher, ale nie podała kodu. Dopytaj o niego, a kod wpiszesz w planie („Przesuń lub usuń wizytę”).</p>' : ''}
        <p class="error" id="okWarn" role="status" hidden style="margin:0"></p>
        <p class="small" style="margin:0">Wizyta wejdzie do planu dnia, a klientka zobaczy ją na karcie i dostanie powiadomienie oraz SMS.${r.move_from ? ' Stary termin zniknie z planu.' : ''} <b>Wpisz ten termin także w Booksy</b>${r.move_from ? ' (i usuń tam stary)' : ''}, żeby nikt inny go nie zarezerwował.</p>
        <p class="error" id="okErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit">Potwierdź</button>
      </form>`);
    // ostrzeżenie o kolizji z planem dnia (nie blokuje potwierdzenia)
    const warn = async () => {
      const el = $('#okWarn'); if (!el) return;
      const day = $('#okDay').value, time = $('#okTime').value;
      let res = null;
      if (day && time) { try { res = await Api.slotConflict(day, time, $('#okSvc').value || r.service, r.card_id); } catch (ex) { res = null; } }
      el.textContent = res ? 'Uwaga: ' + res : ''; el.hidden = !res;
    };
    ['#okDay', '#okTime', '#okSvc'].forEach((id) => $(id).addEventListener('change', warn));
    warn();
    $('#okForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await Api.requestConfirm(r.id, $('#okDay').value, $('#okTime').value, $('#okSvc').value || r.service);
        toast('Termin potwierdzony i dodany do planu.');
        closeSheet(); loadRequests();
      } catch (ex) { const el = $('#okErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }

  function openDecline(r) {
    openSheet(`${bar('Termin nie pasuje')}
      <p class="lead" style="margin-top:-8px">${esc(r.name)} · ${esc(dateLabel(r.pref_day))}. Odpowiedź zobaczy na karcie i w powiadomieniu.</p>
      <form class="panel" id="noForm">
        <div class="field"><label for="noMsg">Odpowiedź dla klientki</label><textarea class="input" id="noMsg" rows="3" maxlength="300">Ten termin jest już zajęty. Wolne mam np. </textarea></div>
        <p class="error" id="noErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit">Wyślij odpowiedź</button>
      </form>`);
    $('#noForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await Api.requestDecline(r.id, $('#noMsg').value);
        toast('Odpowiedź wysłana.');
        closeSheet(); loadRequests();
      } catch (ex) { const el = $('#noErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }

  // ---------- program poleceń ----------
  // refs: lista poleceń z bazy; refWelcome: karty z czekającym −10% (znaczek w planie dnia)
  let refs = [], refWelcome = new Set();
  const REF_SEEN = 'tctd.refSeen';
  const refSeen = () => { try { return localStorage.getItem(REF_SEEN) || ''; } catch (e) { return ''; } };
  async function loadRefs() {
    try { refs = await Api.referralsList(); } catch (e) { refs = []; } // baza jeszcze bez programu poleceń
    refWelcome = new Set(refs.filter((r) => r.ref_welcome).map((r) => r.id));
    const box = $('#refs');
    if (!box || !refs.length) { if (box) box.innerHTML = ''; return; }
    const seen = refSeen();
    const fresh = refs.filter((r) => !seen || r.created_at > seen);
    const status = (r) => !r.ref_rewarded_at ? '<span class="gold">czeka na 1. wizytę · −10%</span>'
      : 'była ✓ · pieczątka dla ' + esc(r.referrer_name.split(/\s+/)[0]) + (r.ref_welcome ? ' · −10% jeszcze na pojedynczy rytuał' : '');
    box.innerHTML = `
      ${fresh.length ? `<div class="panel panel--gold" style="padding:14px 16px;gap:8px">
        <span class="eyebrow eyebrow--gold">${fresh.length === 1 ? 'Nowa karta z polecenia' : 'Nowe karty z polecenia: ' + fresh.length}</span>
        ${fresh.map((r) => `<button class="linkbtn" style="text-align:left;text-decoration:none;color:var(--text)" data-open="${esc(r.id)}"><b>${esc(r.name)}</b> · poleciła ją ${esc(r.referrer_name)} · <span class="gold">pierwszy rytuał −10%</span></button>`).join('')}
        <button class="btn btn--line btn--sm" id="refSeenBtn">OK, widzę</button>
      </div>` : ''}
      <details class="panel" style="padding:14px 16px;gap:8px">
        <summary class="eyebrow" style="cursor:pointer">Program poleceń · ${refs.length} ${UI.plural(refs.length, 'polecenie', 'polecenia', 'poleceń')}${refWelcome.size ? ' · ' + refWelcome.size + ' z −10%' : ''}</summary>
        <div style="display:flex;flex-direction:column;gap:2px;margin-top:8px">${refs.map((r) => `<button class="list-row" data-open="${esc(r.id)}" style="width:100%;background:none;border:none;border-bottom:1px solid var(--line-soft);color:inherit;text-align:left;padding:10px 0;flex-direction:column;align-items:flex-start;gap:2px"><span>${esc(r.name)} <span class="small">← ${esc(r.referrer_name)}</span></span><span class="small">${UI.fmtShort(r.created_at)} · ${status(r)}</span></button>`).join('')}</div>
      </details>`;
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open)));
    const sb = $('#refSeenBtn');
    if (sb) sb.addEventListener('click', () => { try { localStorage.setItem(REF_SEEN, refs[0].created_at); } catch (e) { /* ignore */ } loadRefs(); });
  }

  // Kropka na ikonie aplikacji = powiadomienie, które wciąż wisi na pasku telefonu.
  // Po wejściu do panelu pokazujemy, czego dotyczyło, i zdejmujemy je z paska (kropka znika).
  const PUSH_SEEN = 'tctd.pushSeen';
  const pushTime = (iso) => {
    const d = new Date(iso), t = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
    const day = d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
    return day === Rules.dayPL(0) ? 'dziś ' + t : day === Rules.dayPL(-1) ? 'wczoraj ' + t : d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' }) + ' ' + t;
  };
  async function readPushLog() {
    try {
      const c = await caches.open('powiadomienia');
      const r = await c.match('dziennik.json');
      return r ? await r.json() : [];
    } catch (e) { return []; }
  }
  async function loadPushLog() {
    const box = $('#pushLog');
    if (!box || !('serviceWorker' in navigator)) return;
    let reg = null, shown = [];
    try { reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 3000))]); } catch (e) { reg = null; }
    try { shown = reg && reg.getNotifications ? await reg.getNotifications() : []; } catch (e) { shown = []; }
    const log = await readPushLog();
    let seen = '';
    try { seen = localStorage.getItem(PUSH_SEEN) || ''; } catch (e) { /* ignore */ }
    const fresh = log.filter((n) => !seen || n.at > seen);
    // powiadomienia z paska, które przyszły jeszcze przed tą wersją (bez wpisu w dzienniku)
    shown.forEach((n) => {
      if (!fresh.some((f) => f.title === n.title && f.body === n.body)) fresh.push({ title: n.title, body: n.body, at: new Date(n.timestamp || Date.now()).toISOString() });
    });
    fresh.sort((a, b) => (a.at < b.at ? 1 : -1));
    // treść jest już w panelu, więc zdejmujemy powiadomienia z paska i kropkę z ikony
    shown.forEach((n) => { try { n.close(); } catch (e) { /* ignore */ } });
    try { if (navigator.clearAppBadge) navigator.clearAppBadge(); } catch (e) { /* ignore */ }
    if (!document.body.contains(box)) return;
    if (!fresh.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="panel panel--gold" style="padding:14px 16px;gap:10px">
      <span class="eyebrow eyebrow--gold">${fresh.length === 1 ? 'Nowe powiadomienie' : 'Nowe powiadomienia: ' + fresh.length}</span>
      ${fresh.slice(0, 10).map((n) => `<div style="display:flex;flex-direction:column;gap:2px;border-bottom:1px solid var(--line-soft);padding-bottom:8px">
        <span><b>${esc(n.title || 'Powiadomienie')}</b> <span class="small">· ${esc(pushTime(n.at))}</span></span>
        ${n.body ? `<span class="small" style="color:var(--text-2);white-space:pre-line">${esc(n.body)}</span>` : ''}
      </div>`).join('')}
      <button class="btn btn--line btn--sm" id="pushSeenBtn">OK, widzę</button>
    </div>`;
    $('#pushSeenBtn').addEventListener('click', () => {
      try { localStorage.setItem(PUSH_SEEN, new Date().toISOString()); } catch (e) { /* ignore */ }
      box.innerHTML = '';
    });
  }

  // Powiadomienia dla studia na tym telefonie: włącza się raz, nie codziennie (sekcja na dole panelu).
  async function loadOwnerPush() {
    const box = $('#ownerPushBox');
    if (!box || !('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) return;
    let sub = null;
    try {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 3000))]);
      sub = reg ? await reg.pushManager.getSubscription() : null;
    } catch (e) { sub = null; }
    if (!document.body.contains(box)) return;
    const perm = Notification.permission, on = perm === 'granted' && !!sub;
    box.hidden = false;
    box.innerHTML = `<span class="eyebrow">Ustawienia · powiadomienia studia</span>
      <span class="small" style="color:var(--text-2)">${on ? '<span class="gold">Włączone na tym telefonie.</span> Nie trzeba ich klikać codziennie: telefon sam dostaje wieczorny przegląd jutrzejszego dnia i urodzin oraz nowe prośby o termin.'
        : perm === 'denied' ? 'Zablokowane w ustawieniach telefonu dla tej strony. Odblokuj powiadomienia w ustawieniach przeglądarki, a potem wróć tutaj.'
        : 'Wyłączone na tym telefonie. Włącz raz, a telefon będzie dostawał wieczorny przegląd jutrzejszego dnia i urodzin oraz nowe prośby o termin.'}</span>
      ${perm === 'denied' ? '' : `<button class="btn btn--line btn--sm" id="ownerPushBtn" style="align-self:flex-start">${on ? 'Włącz ponownie (gdyby nie przychodziły)' : 'Włącz powiadomienia'}</button>`}`;
    const log = await readPushLog();
    if (log.length && document.body.contains(box)) box.insertAdjacentHTML('beforeend', `<details style="margin-top:4px">
      <summary class="small" style="cursor:pointer">Historia powiadomień na tym telefonie (${log.length})</summary>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">${log.map((n) => `<div style="display:flex;flex-direction:column;gap:2px"><span class="small"><b>${esc(n.title || 'Powiadomienie')}</b> · ${esc(pushTime(n.at))}</span>${n.body ? `<span class="small" style="color:var(--text-2);white-space:pre-line">${esc(n.body)}</span>` : ''}</div>`).join('')}</div>
    </details>`);
    const b = $('#ownerPushBtn');
    if (b) b.addEventListener('click', enableOwnerPush);
  }
  async function enableOwnerPush() {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { UI.toast('Bez zgody powiadomień nie będzie.'); return renderHome(); }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ToBytes(CFG.PUSH_PUBLIC_KEY) });
      await Api.saveStaffPush(sub.toJSON());
      UI.toast('Powiadomienia dla studia włączone na tym telefonie.');
      renderHome();
    } catch (e) { fail(e); }
  }
  function base64ToBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  }

  async function loadPlan() {
    const box = $('#plan');
    if (!box) return;
    let plan;
    const day = planDay;
    let deps = [];
    let breaks = null; // przerwy po wizytach (skracanie-przerwy.sql); null = baza jeszcze bez tego pliku
    let sources = null; // wizyty z Wolnego Okienka (pelny-most.sql); null = baza jeszcze bez tego pliku
    let woDone = null; // odbyte w Wolnym Okienku bez pieczątki (pelny-most-2.sql)
    let vouchers = null; // vouchery wizyt (vouchery-wizyty.sql); null = baza jeszcze bez tego pliku
    try {
      const [from, to] = day < 2 ? [Rules.dayPL(day), Rules.dayPL(day)] : [Rules.dayPL(2), Rules.dayPL(PLAN_AHEAD)];
      [plan, deps, breaks, sources] = await Promise.all([day < 2 ? Api.planList(from) : Api.planRange(from, to),
        Api.depositsPlan ? Api.depositsPlan(from, to).catch(() => []) : [],
        Api.planBreaks ? Api.planBreaks(from, to).catch(() => null) : null,
        Api.planSources ? Api.planSources(from, to).catch(() => null) : null,
        Api.planVouchers ? Api.planVouchers(from, to).catch(() => null) : null]).then((r) => { vouchers = r[4]; return r.slice(0, 4); });
      woDone = Api.planWoDone ? await Api.planWoDone().catch(() => null) : null;
    } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; return; }
    if (day !== planDay) return; // w międzyczasie wybrano inny dzień
    // wizyta umówiona w Wolnym Okienku: można ją zmienić tutaj, zmiana sama wróci do Wolnego Okienka
    // wizyta z Booksy (pelny-most-2.sql): też do zmiany tutaj, zmiana idzie przez Wolne Okienko do Booksy
    plan.forEach((p) => {
      const src = p.booking_id && sources ? sources[String(p.id)] : null;
      p.wo = src === 'wo';
      p.editable = !p.booking_id || src === 'wo' || src === 'booksy';
      p.voucher = vouchers ? vouchers[String(p.id)] || null : null;
    });
    const depOf = (p) => (deps || []).find((d) => String(d.plan_id) === String(p.id));
    // przerwa po wizycie z godziną: { min, short } albo null (bez godziny, zapisana albo baza bez skracanie-przerwy.sql)
    const breakOf = (p) => {
      if (!breaks || !p.start_at || p.status !== 'planned') return null;
      const own = breaks.plan ? breaks.plan[String(p.id)] : undefined;
      return own === undefined || own === null ? { min: breaks.default, short: false } : { min: own, short: true };
    };
    // odbyte w Wolnym Okienku: przypomnienie o pieczątce (rodzaj pieczątki wybiera studio)
    const woDoneBox = (woDone || []).length ? `<div class="hint hint--reward" style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px">
        <span class="strong">Odbyta w Wolnym Okienku: wbij pieczątkę</span>
        ${woDone.map((w) => `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
          <span class="small" style="color:var(--text);flex:1 1 160px">${esc(w.name)} · ${esc(w.today ? 'dziś' : dateLabel(w.day))}${w.start_at ? ', ' + esc(new Date(w.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })) : ''}${w.service ? ' · ' + esc(w.service) : ''}</span>
          ${w.card_id ? `<button class="btn btn--gold btn--sm" data-wodone-open="${esc(w.card_id)}" data-wodone-plan="${w.today ? esc(w.plan_id) : ''}">Wbij pieczątkę</button>` : ''}
          <button class="btn btn--ghost btn--sm" data-wodone-hide="${esc(w.plan_id)}">Ukryj</button></div>`).join('')}
      </div>` : '';
    if (!plan.length && day < 2 && absenceNote(Rules.dayPL(day))) { box.innerHTML = offBanner(absenceNote(Rules.dayPL(day))); return; }
    if (!plan.length) { box.innerHTML = '<div class="panel" style="padding:16px"><span class="small">' + (day < 2 ? 'Na ' + DAY_NAME[day] + ' nikogo jeszcze nie dodano.' : 'Na kolejne ' + PLAN_AHEAD + ' dni nie ma jeszcze żadnych wizyt.') + '</span></div>'; return; }
    const todo = plan.filter((p) => p.status === 'planned').length;
    const hhmm = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
    const row = (p) => {
      const done = p.status !== 'planned';
      const pkg = Rules.pkgFromService(p.service);
      const voucher = p.status === 'voucher' || !!p.voucher || Rules.isVoucher(p.service);
      const tags = (p.booking_id ? ' <span class="tag">' + (p.wo ? 'Wolne Okienko' : 'Booksy') + '</span>' : '') + (p.conflict ? ' <span class="tag">kolizja</span>' : '') +
        (pkg && pkg.type === 'visit' ? ' <span class="tag tag--solid">Wizyta z pakietu</span>' : '') +
        (!day && p.bday_today && p.birthday_used_year !== Rules.todayPL().y ? ' <span class="tag tag--solid">urodziny</span>' : '') +
        (refWelcome.has(p.card_id) && !done ? ' <span class="tag tag--solid">z polecenia −10%</span>' : '') +
        (depOf(p) ? ' <span class="tag tag--solid">zadatek ' + esc(zl(depOf(p).amount)) + '</span>' : '') +
        (voucher ? ' <span class="tag tag--solid">Voucher · 0 zł</span>' : '') +
        (p.voucher ? voucherTag(p.voucher) : voucher && !done ? ' <span class="tag">voucher bez kodu</span>' : '');
      const meta = (p.start_at ? hhmm(p.start_at) + ' · ' : done || p.booking_id ? '' : 'bez godziny · ') + (p.service || 'rytuał') + ' · ' +
        (!p.card_id ? 'bez karty, przypisz w Integracjach' : done ? (MODE_LABEL[p.status] || p.status) : p.stamps + '/10' + (p.stamps === 4 ? (day ? ' · −15%' : ' · teraz −15%') : p.stamps === 9 ? (day ? ' · −30%' : ' · teraz −30%') : ''));
      const target = p.card_id ? `data-open="${esc(p.card_id)}" data-plan="${day ? '' : esc(p.id)}"` : 'data-integr="1"';
      const editBtn = `<button class="linkbtn" data-plan-edit="${esc(p.id)}" style="text-align:left;min-height:34px;padding:0 6px 4px 0;font-size:13.5px">${p.editable ? 'Edytuj wizytę' : 'Usuń z planu'}</button>`;
      const brk = breakOf(p);
      const breakBtn = brk === null ? '' : `<button class="linkbtn" data-plan-break="${esc(p.id)}" style="text-align:left;min-height:34px;padding:0 6px 4px 0;font-size:13.5px">${brk.short ? 'Przerwa po: ' + brk.min + ' min (skrócona)' : 'Skróć przerwę po (' + brk.min + ' min)'}</button>`;
      const rebookBtn = p.card_id ? `<button class="linkbtn" data-plan-rebook="${esc(p.id)}" style="text-align:left;min-height:44px;padding:0 6px 4px 0;font-size:13.5px">Umów ponownie</button>` : '';
      const timeLink = !done || rebookBtn ? `<div style="flex-basis:100%;display:flex;flex-wrap:wrap;align-items:center;column-gap:16px;padding-left:58px">${done ? '' : editBtn + breakBtn}${rebookBtn}</div>` : '';
      return `<div class="client" style="flex-wrap:wrap;row-gap:0">
        <button class="client__main" ${target} style="${done ? 'opacity:.6' : ''}">
          <span class="avatar" style="${done ? 'background:var(--gold);color:var(--on-gold);border-color:var(--gold)' : ''}">${done ? '✓' : esc(UI.initials(p.name))}</span>
          <span><span class="client__name">${esc(p.name)}${tags}</span>
          <span class="client__meta">${esc(meta)}</span></span>
        </button>
        ${done ? '' : `<button class="plus plus--ghost" data-plan-del="${esc(p.id)}" aria-label="Usuń z planu: ${esc(p.name)}">×</button>${day || !p.card_id ? '' : `<button class="plus" data-open="${esc(p.card_id)}" data-plan="${esc(p.id)}" aria-label="Zapisz wizytę: ${esc(p.name)}">›</button>`}`}
        ${timeLink}
        ${depOf(p) && !voucher ? depNote(p, depOf(p), !day) : ''}
      </div>`;
    };
    const depNote = (p, d, today) => `<div class="hint hint--reward" style="flex-basis:100%;display:flex;flex-direction:column;gap:6px;margin:2px 0 8px">
        <span class="strong">Zadatek wpłacony: ${esc(zl(d.amount))}</span>
        <span class="small" style="color:var(--text)">Pomniejsz paragon i opłatę od klientki o ${esc(zl(d.amount))}${d.paid_at ? ' (wpłata ' + esc(UI.fmtShort(d.paid_at)) + ')' : ''}.</span>
        ${today ? `<div class="btn-row"><button class="btn btn--gold btn--sm" data-dep-rc="${esc(p.id)}">Paragon minus zadatek</button><button class="btn btn--ghost btn--sm" data-dep-done="${esc(d.alert_id)}">Rozliczony</button></div>` : ''}
      </div>`;
    if (day < 2) {
      const off = absenceNote(Rules.dayPL(day));
      box.innerHTML = woDoneBox + (off ? offBanner(off) : '') + '<div class="panel panel--tight">' + plan.map(row).join('') + '</div>' + (todo || day ? '' : '<p class="small gold" style="margin:8px 0 0">Wszystkie wizyty z planu są zapisane.</p>');
    } else {
      // kolejne dni: wizyty pogrupowane według dnia
      const days = [...new Set(plan.map((p) => p.day))];
      box.innerHTML = woDoneBox + '<div style="display:flex;flex-direction:column;gap:12px">' + days.map((d) => {
        const list = plan.filter((p) => p.day === d);
        const off = absenceNote(d);
        return `<div style="display:flex;flex-direction:column;gap:6px"><span class="small">${esc(dateLabel(d).replace(/^./, (ch) => ch.toUpperCase()))} · ${list.length} ${list.length === 1 ? 'wizyta' : list.length < 5 ? 'wizyty' : 'wizyt'}${off ? ' <span class="tag">' + esc(off) + '</span>' : ''}</span><div class="panel panel--tight">${list.map(row).join('')}</div></div>`;
      }).join('') + '</div>';
    }
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open, +b.dataset.plan || b.dataset.plan)));
    box.querySelectorAll('[data-wodone-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.wodoneOpen, +b.dataset.wodonePlan || null)));
    box.querySelectorAll('[data-wodone-hide]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await Api.planWoDoneHide(+b.dataset.wodoneHide); } catch (e) { fail(e); }
      loadPlan();
    }));
    box.querySelectorAll('[data-integr]').forEach((b) => b.addEventListener('click', () => { tab = 'integr'; renderHome(); window.scrollTo(0, 0); }));
    const pick = (id) => { const p = plan.find((x) => String(x.id) === id); if (p && !p.day) p.day = Rules.dayPL(day); return p; };
    box.querySelectorAll('[data-plan-edit]').forEach((b) => b.addEventListener('click', () => {
      const p = pick(b.dataset.planEdit);
      if (p && !p.editable) openPlanCancel(p); else openPlanEdit(p);
    }));
    box.querySelectorAll('[data-plan-rebook]').forEach((b) => b.addEventListener('click', () => {
      const p = pick(b.dataset.planRebook);
      if (p && p.card_id) openPlanAdd({ id: p.card_id, name: p.name }, Rules.dayPL(0), p.service, false, true);
    }));
    // odwołana wizyta: usunięcie z planu (karta i pieczątki zostają bez zmian)
    box.querySelectorAll('[data-plan-break]').forEach((b) => b.addEventListener('click', () => {
      const p = pick(b.dataset.planBreak);
      if (p) openPlanBreak(p, breakOf(p), breaks.default);
    }));
    box.querySelectorAll('[data-plan-del]').forEach((b) => b.addEventListener('click', () => openPlanCancel(pick(b.dataset.planDel))));
    box.querySelectorAll('[data-dep-rc]').forEach((b) => b.addEventListener('click', () => {
      const p = pick(b.dataset.depRc), d = depOf(p);
      openReceipt({ service: p.service, minus: d.amount, alertId: d.alert_id, name: p.name, phone: p.phone, card_id: p.card_id });
    }));
    box.querySelectorAll('[data-dep-done]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await UI.ask('Oznaczyć zadatek jako rozliczony? Przypomnienie zniknie z planu.', 'Rozliczony'))) return;
      b.disabled = true;
      try { await Api.riskAlertDepositSettle(+b.dataset.depDone); toast('Zadatek rozliczony.'); } catch (e) { fail(e); }
      loadPlan(); loadRisks();
    }));
  }

  // kto ma kartę w aplikacji (otwartą z ikony); null = baza jeszcze bez tej funkcji, wtedy jak dawniej
  let appMap = null;
  async function loadAppStatus() {
    try { appMap = await Api.appStatus(); } catch (e) { appMap = null; }
  }
  const hasApp = (c) => appMap ? !!appMap[c.id] : c.source !== 'studio';

  // ---------- pomiar: karta w telefonach (Android / iPhone) i powody braku aplikacji ----------
  const WHY = [
    ['nie_wiedziala', 'Nie wiedziała jak'],
    ['spoza_sklepu', 'Nie instaluje rzeczy spoza sklepu'],
    ['nie_potrzebuje', 'Nie potrzebuje'],
    ['inne', 'Inne']
  ];
  const whyLabel = (r) => (WHY.find((w) => w[0] === r) || [r, r])[1];
  let instStats = null;    // null = baza jeszcze bez pomiaru (plik pomiar-instalacji.sql)
  let instOpen = false;
  async function fetchInstallStats() {
    try { instStats = Api.installStats ? await Api.installStats() : null; } catch (e) { instStats = null; }
    return instStats;
  }
  async function loadInstallStats() {
    const box = $('#instStats');
    if (!box) return;
    const [st, apps] = await Promise.all([fetchInstallStats(), Api.appStatus().catch(() => ({}))]);
    if (!st || !$('#instStats')) { box.innerHTML = ''; return; }
    // porównanie: stare słowa instrukcji (przed CFG.INSTALL_NEW_WORDS_FROM) i nowe (od tego dnia)
    const sw = CFG.INSTALL_NEW_WORDS_FROM;
    const wSum = (w, pl) => st.funnel.filter((f) => f.words === w && f.platform === pl).reduce((a, f) => a + (f.viewed || 0), 0);
    const newApps = (w, pl) => Object.values(apps || {}).filter((a) => a.platform === pl && a.first >= st.from && (w === 'nowa' ? Rules.dayPL(0) >= sw && a.first.slice(0, 10) >= sw : a.first.slice(0, 10) < sw)).length;
    const cmp = sw ? `<span class="eyebrow">Stare i nowe słowa instrukcji (zmiana ${esc(UI.fmtShort(sw + 'T12:00:00'))})</span>
        <div class="panel panel--tight">
          <div class="list-row"><span class="small">Krok</span><span class="small">stare · nowe</span></div>
          ${['android', 'iphone'].map((pl) => { const L = pl === 'android' ? 'Android' : 'iPhone'; return `<div class="list-row"><span>${L}: widziały instrukcję</span><span>${wSum('stara', pl)} · ${wSum('nowa', pl)}</span></div><div class="list-row"><span>${L}: nowe karty na ekranie</span><span>${newApps('stara', pl)} · ${newApps('nowa', pl)}</span></div>`; }).join('')}
        </div>
        <span class="small" style="color:var(--muted)">Przy kilkunastu wejściach różnica o 1 albo 2 osoby to jeszcze przypadek, nie wynik.</span>` : '';
    const sum = (pl, k) => st.funnel.filter((f) => f.platform === pl).reduce((a, f) => a + (f[k] || 0), 0);
    const c = st.cards, noApp = c.total - c.app;
    const seen = st.no_app_seen || {};
    const rs = st.reasons || {}, rTotal = Object.values(rs).reduce((a, n) => a + n, 0);
    const worry = (rs.nie_wiedziala || 0) + (rs.spoza_sklepu || 0);
    const row = (label, a, i) => `<div class="list-row"><span>${label}</span><span style="white-space:nowrap">${a} · ${i}</span></div>`;
    box.innerHTML = `<section class="panel" style="gap:10px">
      <button class="row linkbtn" id="instToggle" aria-expanded="${instOpen}" style="text-decoration:none;color:inherit;width:100%"><span class="eyebrow eyebrow--gold">Pomiar: karta w telefonach</span><span class="small">${instOpen ? 'zwiń' : 'pokaż'}</span></button>
      <span class="small" style="margin:0">Aplikację ma ${c.app} z ${c.total} klientek: Android ${c.android}, iPhone ${c.iphone}${c.other ? ', inny ' + c.other : ''}${c.unknown ? ', jeszcze nieznany ' + c.unknown : ''}. Bez aplikacji: ${noApp}.</span>
      ${instOpen ? `
        ${c.unknown ? '<span class="small" style="color:var(--muted)">„Jeszcze nieznany” to karty dodane przed pomiarem. Typ telefonu dopisze się sam przy ich najbliższym otwarciu.</span>' : ''}
        <span class="eyebrow">Od ${esc(UI.fmtShort(st.from))}</span>
        <div class="panel panel--tight">
          <div class="list-row"><span class="small">Krok</span><span class="small">Android · iPhone</span></div>
          ${row('Widziały instrukcję w przeglądarce', sum('android', 'viewed'), sum('iphone', 'viewed'))}
          ${row('z tego w Messengerze lub Instagramie', sum('android', 'in_app'), sum('iphone', 'in_app'))}
          ${row('Stuknęły „Dodaj kartę do ekranu”', sum('android', 'prompt'), '–')}
          ${row('Potwierdziły dodanie', sum('android', 'accepted'), '–')}
          ${row('Zrezygnowały w okienku telefonu', sum('android', 'dismissed'), '–')}
          ${row('Nowe karty na ekranie telefonu', c.new_android, c.new_iphone)}
          ${row('Klientki bez aplikacji, które otworzyły link', seen.android || 0, seen.iphone || 0)}
        </div>
        ${cmp}
        <span class="small" style="color:var(--muted)">Na iPhonie telefon nie mówi stronie, czy ktoś dodał ikonę, więc widać tylko początek i koniec drogi.</span>
        <span class="eyebrow">Dlaczego bez aplikacji (${rTotal} ${UI.plural(rTotal, 'odpowiedź', 'odpowiedzi', 'odpowiedzi')})</span>
        <div class="panel panel--tight">${WHY.map((w) => `<div class="list-row"><span>${w[1]}</span><span>${rs[w[0]] || 0}</span></div>`).join('')}</div>
        ${rTotal ? `<span class="small">${worry} z ${rTotal} to „nie wiedziała jak” albo „spoza sklepu”. Próg z planu: co najmniej 1 na 4, głównie na Androidzie, wtedy Google Play ma sens.</span>` : '<span class="small">Odpowiedzi zaznaczasz w karcie klientki z oznaczeniem „bez aplikacji”, przy wizycie.</span>'}
        ${(st.notes || []).filter((n) => n.note).slice(0, 5).map((n) => `<div class="hint"><span class="strong">${esc(n.name)}</span> · ${esc(whyLabel(n.reason))}: ${esc(n.note)}</div>`).join('')}` : ''}
    </section>`;
    $('#instToggle').addEventListener('click', () => { instOpen = !instOpen; loadInstallStats(); });
  }

  // pytanie przy karcie bez aplikacji: „Dlaczego nie masz karty w telefonie?”
  function fillWhy(c) {
    const box = sheetIn.querySelector('#whyBox');
    if (!box || !instStats) return;
    const cur = (instStats.reason_map || {})[c.id] || null;
    box.hidden = false;
    box.innerHTML = `<span class="eyebrow eyebrow--gold">Zapytaj przy wizycie</span>
      <span class="strong">„Dlaczego nie masz karty w telefonie?”</span>
      <div class="field"><label class="small" for="whyNote">Jej słowa (opcjonalnie, wpisz przed wyborem odpowiedzi)</label><input class="input" id="whyNote" maxlength="200" value="${esc((cur && cur.note) || '')}" placeholder="np. boi się wirusów, ma mało miejsca"></div>
      <div style="display:flex;flex-direction:column;gap:8px">${WHY.map((w) => `<button class="btn ${cur && cur.reason === w[0] ? 'btn--gold' : 'btn--ghost'} btn--sm" style="width:100%" data-why="${w[0]}" aria-pressed="${!!(cur && cur.reason === w[0])}">${w[1]}</button>`).join('')}</div>
      ${cur ? `<span class="small" style="color:var(--muted)">Zapisano ${esc(UI.fmtShort(cur.at))}. Stuknij inną odpowiedź, żeby zmienić.</span><button class="linkbtn" id="whyClear" style="align-self:flex-start">Usuń odpowiedź</button>` : ''}`;
    const save = async (reason) => {
      try {
        const r = await Api.installReasonSet(c.id, reason, reason ? box.querySelector('#whyNote').value : null);
        instStats.reason_map = instStats.reason_map || {};
        if (r) instStats.reason_map[c.id] = r; else delete instStats.reason_map[c.id];
        toast(r ? 'Zapisano odpowiedź: ' + whyLabel(reason) + '.' : 'Usunięto odpowiedź.');
        fillWhy(c);
        loadInstallStats();
      } catch (e) { fail(e); }
    };
    box.querySelectorAll('[data-why]').forEach((b) => b.addEventListener('click', () => save(b.dataset.why)));
    const cl = box.querySelector('#whyClear');
    if (cl) cl.addEventListener('click', () => save(null));
  }

  async function loadList() {
    const box = $('#list');
    if (!box) return;
    let list;
    try { [list] = await Promise.all([Api.listCards(query), loadAppStatus()]); } catch (e) { box.innerHTML = '<p class="error" style="padding:12px">' + esc(e.message) + '</p>'; return; }
    const y = Rules.todayPL().y;
    const bdays = list.filter((c) => c.bday_today);
    const bBox = $('#bdays');
    if (bBox && !query) {
      bBox.innerHTML = bdays.length ? `<div class="panel panel--gold" style="padding:14px 16px;gap:6px"><span class="eyebrow eyebrow--gold">Urodziny dziś</span>${bdays.map((c) => `<button class="linkbtn" style="text-align:left;text-decoration:none;color:var(--text)" data-open="${esc(c.id)}">${esc(c.name)} · ${c.birthday_used_year === y ? 'rabat już wykorzystany' : '<span class="gold">−20% na dzisiejszy rytuał</span>'}</button>`).join('')}</div>` : '';
      bBox.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open)));
    }
    if (!list.length) { box.innerHTML = '<p class="small" style="padding:14px 4px">' + (query ? 'Brak klientek o tej nazwie.' : 'Nie ma jeszcze żadnych kart.') + '</p>'; return; }
    const appCount = appMap && !query ? `<p class="small" style="padding:10px 4px 2px;margin:0">Aplikację ma ${list.filter(hasApp).length} z ${list.length} klientek.</p>` : '';
    box.innerHTML = appCount + list.map((c) => {
      const tag = (c.bday_today ? ' · urodziny dziś' : c.stamps === 4 ? ' · następna −15%' : c.stamps === 9 ? ' · następna −30%' : c.stamps >= 10 ? ' · karta pełna' : '') + (hasApp(c) ? '' : ' · bez aplikacji');
      return `<div class="client">
        <button class="client__main" data-open="${esc(c.id)}">
          <span class="avatar">${esc(UI.initials(c.name))}</span>
          <span><span class="client__name">${esc(c.name)}</span><span class="client__meta">${c.stamps} / 10 pieczątek${esc(tag)}</span></span>
        </button>
        <button class="plus" data-plan-add="${esc(c.id)}" aria-label="Dodaj ${esc(c.name)} do planu na ${esc(targetName())}">+</button>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCard(b.dataset.open)));
    box.querySelectorAll('[data-plan-add]').forEach((b) => b.addEventListener('click', () => {
      const c = list.find((x) => String(x.id) === b.dataset.planAdd);
      openPlanAdd(c, planTarget());
    }));
  }

  // ---------- godzina wizyty w planie ----------
  const svcOptions = (sel) => serviceOptions(sel);
  // ostrzeżenie o kolizji z planem / godzinami pracy (nie blokuje zapisu); self = imię tej klientki (jej stara godzina to nie kolizja)
  function timeWarn(dayOf, timeSel, svcSel, warnSel, self, more, card) {
    const run = async () => {
      const el = $(warnSel); if (!el) return;
      const time = $(timeSel).value, day = typeof dayOf === 'function' ? dayOf() : dayOf;
      let res = null;
      if (day && time) { try { res = await Api.slotConflict(day, time, $(svcSel) ? $(svcSel).value : null, card); } catch (ex) { res = null; } }
      if (res && self && /^Nakłada się na: /.test(res)) {
        const others = res.replace(/^Nakłada się na: /, '').split(', ').filter((x) => x.indexOf(self + ' ') !== 0);
        res = others.length ? 'Nakłada się na: ' + others.join(', ') : null;
      }
      el.textContent = res ? 'Uwaga: ' + res : ''; el.hidden = !res;
    };
    [timeSel, svcSel, ...(more || [])].forEach((id) => { const el = id && $(id); if (el) el.addEventListener('change', run); });
    run();
  }

  // dodanie do planu: dowolny dzień (do 30 dni naprzód) i godzina; fromCard = wróć do karty klientki po zapisie
  const whenName = (d) => d === Rules.dayPL(0) ? 'dziś' : d === Rules.dayPL(1) ? 'jutro' : dateLabel(d);
  function openPlanAdd(c, day, service, fromCard, rebook = false) {
    if (!c) return;
    openSheet(`${bar(rebook ? 'Umów kolejną wizytę' : 'Dodaj do planu')}
      <p class="lead" style="margin-top:-8px">${esc(c.name)}</p>
      <form class="panel" id="paForm" novalidate>
        <div class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
          <div class="field"><label for="paDay">Dzień</label><input class="input" id="paDay" type="date" min="${Rules.dayPL(0)}" max="${Rules.dayPL(PLAN_AHEAD)}" value="${esc(day)}" style="min-width:0;width:100%"></div>
          <div class="field"><label for="paTime">Godzina</label><input class="input" id="paTime" type="time" step="900" style="min-width:0;width:100%"></div>
        </div>
        <span class="small" id="paWhen" style="margin-top:-4px"></span>
        <div class="field"><label for="paSvc">Rytuał</label><select class="input" id="paSvc"><option value="">— wybierz (opcjonalnie) —</option>${serviceOptions(service, true, true)}</select></div>
        ${voucherBox('paV', null)}
        <p class="error" id="paWarn" role="status" hidden style="margin:0"></p>
        <p class="error" id="paErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="paSave">Dodaj do planu</button>
      </form>`);
    if (fromCard) {
      const back = sheetIn.querySelector('[data-close]'), fresh = back.cloneNode(true);
      back.replaceWith(fresh); fresh.addEventListener('click', () => renderCard());
    }
    const t = $('#paTime'), d = $('#paDay');
    const label = () => {
      const ok = d.value && d.value >= Rules.dayPL(0) && d.value <= Rules.dayPL(PLAN_AHEAD);
      $('#paWhen').textContent = ok ? whenName(d.value).replace(/^./, (ch) => ch.toUpperCase()) + (t.value ? ', ' + t.value : ', bez godziny') : 'Wybierz dzień od dziś do ' + PLAN_AHEAD + ' dni naprzód.';
      $('#paSave').textContent = rebook ? 'Zapisz wizytę' : t.value ? 'Dodaj na ' + t.value : 'Dodaj bez godziny';
    };
    [t, d].forEach((el) => { el.addEventListener('input', label); el.addEventListener('change', label); });
    label();
    timeWarn(() => d.value, '#paTime', '#paSvc', '#paWarn', null, ['#paDay'], c.id);
    const voucherOf = bindVoucherBox('paV', '#paSvc');
    $('#paForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#paErr');
      let v;
      try { v = voucherOf(); } catch (ex) { err.textContent = ex.message; err.hidden = false; return; }
      if (!d.value || d.value < Rules.dayPL(0) || d.value > Rules.dayPL(PLAN_AHEAD)) { err.textContent = 'Wybierz dzień od dziś do ' + PLAN_AHEAD + ' dni naprzód.'; err.hidden = false; return; }
      if (rebook && !t.value) { err.textContent = 'Wybierz godzinę kolejnej wizyty.'; err.hidden = false; t.focus(); return; }
      const btn = $('#paSave'); btn.disabled = true;
      try {
        if (v) await Api.planAddVoucher(c.id, $('#paSvc').value, d.value, t.value, v.code, v.paper);
        else await Api.planAdd(c.id, $('#paSvc').value, d.value, t.value);
        const msg = 'Dodano do planu: ' + whenName(d.value) + (t.value ? ', ' + t.value : '') + (v ? (v.paper ? ' · voucher papierowy' : ' · voucher ' + v.code) : '') + '.';
        if (fromCard) { pkgPlanned = null; renderCard(); } else closeSheet();
        toast(msg);
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
    if (rebook) {
      d.focus();
      try { d.showPicker?.(); } catch (_) { /* pole daty jest nadal dostępne */ }
    }
  }

  // zmiana wizyty dodanej w aplikacji: inny dzień, godzina, rytuał; stąd też usunięcie z planu
  function openPlanEdit(p) {
    if (!p) return;
    const cur = p.start_at ? new Date(p.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : '';
    const packages = CFG.PACKAGE_VISIT_SERVICES || [];
    const hasSvc = p.service && [...CFG.SERVICES, ...(CFG.VOUCHERS || []), ...packages].includes(p.service);
    openSheet(`${bar('Zmień wizytę')}
      <p class="lead" style="margin-top:-8px">${esc(p.name)}</p>
      <p class="small" style="margin:-10px 0 4px">Teraz: ${esc(whenName(p.day))}${cur ? ', ' + esc(cur) : ', bez godziny'}${p.service ? ' · ' + esc(p.service) : ''}</p>
      <form class="panel" id="peForm" novalidate>
        <div class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
          <div class="field"><label for="peDay">Dzień</label><input class="input" id="peDay" type="date" min="${Rules.dayPL(0)}" max="${Rules.dayPL(PLAN_AHEAD)}" value="${esc(p.day)}" style="min-width:0;width:100%"></div>
          <div class="field"><label for="peTime">Godzina</label><input class="input" id="peTime" type="time" step="900" value="${esc(cur)}" style="min-width:0;width:100%"></div>
        </div>
        <div class="field"><label for="peSvc">Rytuał</label><select class="input" id="peSvc">${hasSvc ? '' : `<option value="">${esc(p.service || '— bez zmian —')}</option>`}${serviceOptions(p.service, true, true)}</select></div>
        ${voucherBox('peV', p.voucher)}
        <p class="error" id="peWarn" role="status" hidden style="margin:0"></p>
        ${p.card_id ? '<label class="check"><input type="checkbox" id="peSms"> <span>Powiadom klientkę o nowym terminie (SMS i powiadomienie w aplikacji)</span></label>' : ''}
        <p class="small" style="margin:0">Bez zaznaczenia klientka nic nie dostanie. Zwolnione okienko nie idzie samo do innych klientek; zobaczysz je w „Wolne godziny”. Zmiana sama trafi do Wolnego Okienka, a stamtąd do Booksy.</p>
        <p class="error" id="peErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="peSave">Zapisz zmianę</button>
      </form>
      <div class="panel" style="padding:14px 16px;gap:8px;margin-top:12px">
        <span class="small">Klientka odwołała albo wizyta trafiła do planu przez pomyłkę?</span>
        <button class="btn btn--line btn--sm" type="button" id="peDel" style="align-self:flex-start">Usuń z planu</button>
      </div>`);
    const d = $('#peDay'), t = $('#peTime');
    const label = () => {
      const changed = d.value !== p.day || t.value !== cur;
      $('#peSave').textContent = !changed ? 'Zapisz zmianę' : 'Przesuń na ' + whenName(d.value || p.day) + (t.value ? ', ' + t.value : '');
    };
    [d, t].forEach((el) => { el.addEventListener('input', label); el.addEventListener('change', label); });
    label();
    timeWarn(() => d.value, '#peTime', '#peSvc', '#peWarn', p.name, ['#peDay'], p.card_id);
    $('#peDel').addEventListener('click', () => openPlanCancel(p));
    // lista bez zmiany (pusta wartość) zostawia obecny rytuał, więc pole vouchera patrzy wtedy na niego
    const svcNow = () => $('#peSvc').value || p.service || '';
    const voucherOf = bindVoucherBox('peV', '#peSvc', svcNow);
    $('#peForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#peErr');
      let v;
      try { v = voucherOf(); } catch (ex) { err.textContent = ex.message; err.hidden = false; return; }
      if (!d.value || d.value < Rules.dayPL(0) || d.value > Rules.dayPL(PLAN_AHEAD)) { err.textContent = 'Wybierz dzień od dziś do ' + PLAN_AHEAD + ' dni naprzód.'; err.hidden = false; return; }
      if (p.booking_id && !t.value) { err.textContent = 'Wizyta z Booksy albo z Wolnego Okienka musi mieć godzinę.'; err.hidden = false; return; }
      const sms = !!($('#peSms') && $('#peSms').checked);
      const btn = $('#peSave'); btn.disabled = true;
      try {
        const r = await Api.planMove(p, d.value, t.value, $('#peSvc').value, sms);
        // voucher: zapis kodu albo „papierowy”; zmiana na zwykły rytuał usuwa voucher z wizyty
        const vChanged = v ? !p.voucher || p.voucher.paper !== v.paper || (p.voucher.code || '') !== (v.code || '') : !!p.voucher;
        if (vChanged && Api.planSetVoucher) {
          try { await Api.planSetVoucher(p.id, v ? v.code : null, v ? v.paper : false); }
          catch (ex) { err.textContent = 'Termin zapisany, ale voucher nie: ' + ex.message; err.hidden = false; btn.disabled = false; loadPlan(); return; }
        }
        closeSheet();
        toast('Wizyta: ' + whenName(d.value) + (t.value ? ', ' + t.value : ', bez godziny') + '.' + (sms ? (r && r.sms ? ' Klientka dostanie SMS.' : ' Brak numeru telefonu, SMS nie poszedł.') : ''));
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
  }

  // przerwa po jednej wizycie: krótsza niż domyślna albo bez przerwy (tylko studio, klientka tego nie widzi)
  function openPlanBreak(p, brk, def) {
    if (!p || !brk) return;
    const cur = new Date(p.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
    const opts = [];
    for (let m = 0; m < def; m += 5) opts.push(m);
    if (brk.short && opts.indexOf(brk.min) < 0 && brk.min !== def) { opts.push(brk.min); opts.sort((a, b) => a - b); }
    openSheet(`${bar('Przerwa po wizycie')}
      <p class="lead" style="margin-top:-8px">${esc(p.name)}</p>
      <p class="small" style="margin:-10px 0 4px">${esc(whenName(p.day))}, ${esc(cur)}${p.service ? ' · ' + esc(p.service) : ''}</p>
      <form class="panel" id="pbForm" novalidate>
        <div class="field"><label for="pbMin">Przerwa po tej wizycie</label><select class="input" id="pbMin">
          <option value=""${brk.short ? '' : ' selected'}>Zwykła (${esc(def)} min)</option>
          ${opts.map((m) => `<option value="${m}"${brk.short && brk.min === m ? ' selected' : ''}>${m === 0 ? 'Bez przerwy' : m + ' min'}</option>`).join('')}
        </select></div>
        <p class="small" style="margin:0">Dotyczy tylko tej wizyty. Krótsza przerwa zwalnia wcześniejszą godzinę po niej: aplikacja zaproponuje ją klientkom w prośbach o termin i pokaże w „Wolne godziny”. Klientki tego ustawienia nie widzą.</p>
        <p class="error" id="pbErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="pbSave">Zapisz przerwę</button>
      </form>`);
    $('#pbForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = $('#pbMin').value, btn = $('#pbSave'); btn.disabled = true;
      try {
        await Api.planSetBreak(p.id, v === '' ? null : +v);
        closeSheet(); loadPlan();
        toast(v === '' ? 'Przerwa po wizycie: zwykła (' + def + ' min).' : v === '0' ? 'Bez przerwy po tej wizycie.' : 'Przerwa po wizycie: ' + v + ' min.');
      } catch (ex) { const err = $('#pbErr'); err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
  }

  // usunięcie z planu: powód (odwołała / pomyłka) i SMS tylko po zaznaczeniu
  function openPlanCancel(p) {
    if (!p) return;
    const cur = p.start_at ? new Date(p.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : '';
    const future = (p.start_at ? new Date(p.start_at) : new Date(p.day + 'T23:59')) > new Date();
    // „Nie przyszła” ma sens od dnia wizyty (godzina już minęła albo wizyta bez godziny dziś)
    const started = p.start_at ? new Date(p.start_at) <= new Date() : p.day <= Rules.dayPL(0);
    openSheet(`${bar('Usuń z planu')}
      <p class="lead" style="margin-top:-8px">${esc(p.name)}</p>
      <p class="small" style="margin:-10px 0 4px">${esc(whenName(p.day))}${cur ? ', ' + esc(cur) : ''}${p.service ? ' · ' + esc(p.service) : ''}</p>
      <form class="panel" id="pcForm" novalidate>
        <span class="eyebrow">Dlaczego usuwasz?</span>
        <label class="check"><input type="radio" name="pcWhy" value="client" checked> <span><b>Klientka odwołała.</b> Wolne okienko może trafić do automatu „Wolne terminy”, tak jak przy odwołaniu w aplikacji. Odwołanie zapisze się w historii odwołań.</span></label>
        ${started ? '<label class="check"><input type="radio" name="pcWhy" value="noshow"> <span><b>Nie przyszła.</b> Bez uprzedzenia. Zapisze się w historii odwołań jako nieodbyta wizyta.</span></label>' : ''}
        <label class="check"><input type="radio" name="pcWhy" value="mistake"> <span><b>Pomyłka w planie.</b> Nikt nie dostanie oferty tego okienka i nic nie trafi do historii odwołań.</span></label>
        ${p.card_id && (!p.booking_id || p.wo) && future ? '<label class="check" id="pcSmsRow"><input type="checkbox" id="pcSms"> <span>Wyślij klientce SMS, że wizyta jest odwołana (i powiadomienie w aplikacji)</span></label>' : ''}
        <p class="small" style="margin:0">Karta i pieczątki zostają bez zmian.${p.booking_id && !p.editable ? ' Rezerwację odwołaj też w Booksy, Booksy samo powiadomi klientkę.' : ' Odwołanie samo trafi do Wolnego Okienka, a stamtąd do Booksy.'}</p>
        <p class="error" id="pcErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="pcSave">Usuń z planu</button>
      </form>`);
    // „Nie przyszła”: bez SMS-u o odwołaniu
    sheetIn.querySelectorAll('input[name="pcWhy"]').forEach((r) => r.addEventListener('change', () => {
      const row = $('#pcSmsRow'); if (row) row.hidden = r.value === 'noshow' && r.checked;
    }));
    $('#pcForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const why = (sheetIn.querySelector('input[name="pcWhy"]:checked') || {}).value || 'client';
      const sms = why !== 'noshow' && !!($('#pcSms') && $('#pcSms').checked);
      const btn = $('#pcSave'); btn.disabled = true;
      try {
        const r = await Api.planCancel(p.id, why, sms);
        closeSheet();
        toast((why === 'noshow' ? 'Zapisano: nie przyszła.' : 'Usunięto z planu.') + (sms ? (r && r.sms ? ' Klientka dostanie SMS.' : ' Brak numeru telefonu, SMS nie poszedł.') : ''));
      } catch (ex) { const el = $('#pcErr'); el.textContent = ex.message; el.hidden = false; btn.disabled = false; }
    });
  }

  // ---------- okno ----------
  function openSheet(html) {
    sheetIn.innerHTML = html;
    sheet.hidden = false;
    sheet.scrollTop = 0;
    document.body.style.overflow = 'hidden';
    const back = sheetIn.querySelector('[data-close]');
    if (back) back.addEventListener('click', closeSheet);
  }
  function closeSheet() {
    sheet.hidden = true;
    document.body.style.overflow = '';
    current = null; currentPlan = null;
    if (tab === 'home') { loadPlan(); loadList(); }
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
  const bar = (title) => `<div class="sheet__bar"><button class="back" data-close>‹ Wróć</button></div><h1 id="sheetTitle">${esc(title)}</h1>`;

  // ---------- karta klientki ----------
  async function openCard(id, planId) {
    currentPlan = planId || null;
    currentPlanSvc = '';
    pkgPlanned = null;
    currentDep = null;
    currentVoucher = null;
    if (currentPlan) {
      try {
        const plan = await Api.planList();
        const p = plan.find((x) => String(x.id) === String(currentPlan));
        if (p && p.service) { lastService = p.service; currentPlanSvc = p.service; }
        if (p && p.status !== 'planned') currentPlan = null;
        if (p && Api.planVoucher) currentVoucher = await Api.planVoucher(p.id).catch(() => null);
        if (p && Api.depositsPlan) currentDep = ((await Api.depositsPlan(Rules.dayPL(0), Rules.dayPL(0)).catch(() => [])) || []).find((d) => String(d.plan_id) === String(p.id)) || null;
      } catch (e) { /* bez planu */ }
    }
    try { [current] = await Promise.all([Api.getCard(id), loadAppStatus()]); } catch (e) { return fail(e); }
    if (!current) return toast('Nie znaleziono karty.', 'error');
    renderCard();
  }

  function renderCard(animate) {
    const c = current;
    const y = Rules.todayPL().y;
    const info = UI.nextVisitInfo(c.stamps);
    const full = c.stamps >= 10;
    const bdayAvail = c.bday_today && c.birthday_used_year !== y;
    // wizyta z planu z Booksy o nazwie pakietowej: od razu podświetlam właściwy przycisk
    const auto = currentPlan ? Rules.pkgFromService(currentPlanSvc) : null;
    const autoMode = auto ? (auto.type === 'buy' ? 'package_buy' : 'package_visit') : 'stamp';
    const mcls = (m, def) => (m === autoMode ? 'btn--gold' : auto && m === 'stamp' ? 'btn--line' : def);
    const services = serviceOptions(lastService, true, true);
    // Realizacja vouchera ma własny zapis wizyty i daje jedną pieczątkę.
    const vPlan = currentPlan && (currentVoucher || Rules.isVoucher(currentPlanSvc));
    openSheet(`
      ${bar(c.name)}
      <div id="cardTags" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:-8px">
        <span class="tag">KARTA ${esc(c.code)}</span>
        ${hasApp(c) ? '<span class="tag tag--solid">ma aplikację' + (appMap && appMap[c.id] ? (appMap[c.id].platform ? ' · ' + ({ android: 'Android', iphone: 'iPhone', inny: 'inny telefon' }[appMap[c.id].platform] || '') : '') + ' · ostatnio ' + esc(UI.fmtShort(appMap[c.id].last)) : '') + '</span>' : '<span class="tag">bez aplikacji</span>'}
        ${c.bday_today ? '<span class="tag tag--solid">urodziny dziś</span>' : ''}
      </div>
      ${currentPlan ? '<p class="small gold" style="margin:0">Wizyta z planu dnia. Po zapisaniu odhaczy się w planie.</p>' : ''}
      ${currentDep && !vPlan ? `<div class="hint hint--reward" style="display:flex;flex-direction:column;gap:4px"><span class="strong">Zadatek wpłacony: ${esc(zl(currentDep.amount))}</span><span class="small" style="color:var(--text)">Pomniejsz paragon i opłatę od klientki o tę kwotę.</span></div>` : ''}
      ${c.ref_welcome ? `<section class="panel panel--gold" style="gap:6px"><span class="eyebrow eyebrow--gold">Z polecenia${c.referred_by_name ? ' · ' + esc(c.referred_by_name) : ''}</span><span class="strong">Pierwszy pojedynczy rytuał −10%</span><span class="small" style="color:var(--text-2)">Rabat zapisze się sam przy „Pojedynczy rytuał”. Polecająca dostanie pieczątkę po tej wizycie.</span></section>` : ''}
      ${bdayAvail ? `<section class="panel panel--gold bday-today" style="gap:10px"><span class="eyebrow eyebrow--gold">Urodziny dziś · −20%</span><span class="small" style="color:var(--text-2)">Rabat urodzinowy na dzisiejszy rytuał. Nie łączy się z innymi promocjami, więc nie dodaje pieczątki.</span><button class="btn btn--gold" id="bdayBtn">Rytuał urodzinowy −20%</button></section>` : ''}
      <section class="panel">
        <div class="row"><span class="eyebrow eyebrow--gold">Karta rytuałów</span><span class="strong gold" style="font-size:16px">${c.stamps} / 10</span></div>
        ${UI.stampGrid(c.stamps, { small: true, animate })}
        <div class="hint${info.discount ? ' hint--reward' : ''}">${esc(info.text)}</div>
        ${full ? '<button class="btn btn--paper" id="newCardBtn">Rozpocznij nową kartę</button>' : `
          <div class="field"><label for="svc">Rytuał</label><select class="input" id="svc"><option value="">— wybierz (opcjonalnie) —</option>${services}</select></div>
          <span class="label small">Rodzaj wizyty</span>
          ${auto ? `<p class="small" style="margin:0;color:var(--text-2)">W planie ta wizyta to „${esc(currentPlanSvc)}”, czyli <span class="gold">${auto.type === 'buy' ? 'zakup pakietu' + (auto.size ? ' (' + auto.size + ' ' + UI.plural(auto.size, 'rytuał', 'rytuały', 'rytuałów') + ')' : '') : 'wizyta z pakietu'}</span>.</p>` : ''}
          <button class="btn ${mcls('stamp', 'btn--gold')}" data-mode="stamp">Pojedynczy rytuał · +1 pieczątka</button>
          <button class="btn ${mcls('package_buy', 'btn--line')}" data-mode="package_buy">Zakup pakietu · +1 pieczątka</button>`}
        <div id="vVisit" style="display:flex;flex-direction:column;gap:8px" hidden>
          <p class="small" style="margin:0;color:var(--text-2)">Wizyta z vouchera${vPlan && currentVoucher ? (currentVoucher.paper ? ' <span class="gold">papierowego</span> (wykreśl go ze swojej listy)' : ' · kod <span class="gold">' + esc(currentVoucher.code) + '</span>') : ''}. Do zapłaty za rytuał: <strong>0 zł</strong>.</p>
          <button class="btn btn--gold" data-mode="voucher">Wizyta z vouchera · +1 pieczątka</button>
        </div>
        <button class="btn ${mcls('package_visit', 'btn--ghost')}" data-mode="package_visit">Wizyta z pakietu · bez pieczątki</button>
        ${c.stamps > 0 ? '<button class="linkbtn" id="undoBtn" style="align-self:center">Cofnij ostatnią pieczątkę</button>' : ''}
      </section>
      <section class="panel" id="pkgBox" style="gap:10px" hidden></section>
      <button class="btn btn--line" id="cardRebookBtn">Umów ponownie</button>
      <div class="btn-row">
        ${currentPlan ? '' : '<button class="btn btn--ghost" data-plan-btn="0">+ Plan dziś</button>'}
        <button class="btn btn--ghost" data-plan-btn="1">+ Plan jutro</button>
      </div>
      <button class="btn btn--ghost" data-plan-btn="2" style="margin-top:-6px">+ Plan · inny dzień i godzina</button>
      <section class="panel">
        <span class="eyebrow">Karta w telefonie klientki</span>
        <p class="small" style="margin:0">${!hasApp(c) ? 'Klientka nie ma jeszcze aplikacji. Wyślij jej SMS z linkiem: gdy go otworzy, karta połączy się z aplikacją razem ze wszystkimi pieczątkami.' : 'Link przyda się, gdy klientka zmieni telefon albo usunie aplikację.'}</p>
        <a class="btn btn--line" id="smsBtn" href="#">Wyślij SMS ze stanem karty</a>
        <div class="btn-row">
          <button class="btn btn--ghost btn--sm" id="linkQrBtn">Pokaż kod do połączenia</button>
          <button class="btn btn--ghost btn--sm" id="printBtn">Drukuj kartę</button>
        </div>
        <div id="linkQr" hidden></div>
      </section>
      ${!hasApp(c) ? '<section class="panel" id="whyBox" style="gap:10px" hidden></section>' : ''}
      <section class="panel" style="gap:12px">
        <span class="eyebrow">Dane klientki</span>
        ${c.email ? `<div class="row"><span class="small">E-mail</span><span style="overflow-wrap:anywhere;text-align:right">${esc(c.email)}</span></div>` : ''}
        <div class="row"><span class="small">Telefon</span><span>${c.phone ? `<a href="tel:${esc(c.phone.replace(/\s/g, ''))}">${esc(c.phone)}</a>` : '—'}</span></div>
        <div class="row"><span class="small">Urodziny</span><span>${esc(UI.fmtBday(c.bday_day, c.bday_month) || '—')}${c.birthday_used_year === y ? ' <span class="tag">wykorzystane ' + y + '</span>' : ''}</span></div>
        <label class="check" id="smsOkRow" hidden><input type="checkbox" id="smsOk"> <span>Zgoda na SMS (życzenia urodzinowe przychodzą też SMS-em)</span></label>
        <label class="check" id="reviewRow" hidden><input type="checkbox" id="reviewDone"> <span>Wystawiła opinię w Google (nie dostaje już próśb o opinię)</span></label>
        <label class="check small" id="reviewQuietRow" hidden style="margin-left:28px"><input type="checkbox" id="reviewQuiet"> <span>Bez powiadomienia o pieczątce za opinię</span></label>
        <div id="reviewLog" class="hint" hidden style="display:flex;flex-direction:column;gap:4px"></div>
        <div class="row"><span class="small">Karta od</span><span>${esc(UI.fmtDate(c.created_at))}</span></div>
        ${c.referred_by_name ? `<div class="row"><span class="small">Z polecenia</span><span>${esc(c.referred_by_name)}</span></div>` : Api.setReferral ? `<button class="linkbtn" id="refSetBtn" style="align-self:flex-start">Przyszła z polecenia? Przypisz polecającą</button><div id="refSetBox" hidden style="display:flex;flex-direction:column;gap:8px"><input class="input" id="refSetQ" placeholder="Imię lub nazwisko polecającej" autocomplete="off"><div id="refSetList"></div></div>` : ''}
        ${c.ref_count ? `<div class="row"><span class="small">Poleciła</span><span>${c.ref_count} ${UI.plural(c.ref_count, 'osobę', 'osoby', 'osób')}${c.ref_rewarded < c.ref_count ? ' · ' + (c.ref_count - c.ref_rewarded) + ' przed wizytą' : ''}</span></div>` : ''}
        ${c.bonus_stamps ? `<div class="hint">Czeka ${c.bonus_stamps} ${UI.plural(c.bonus_stamps, 'pieczątka', 'pieczątki', 'pieczątek')} za polecenie. Dopisze się sama po najbliższej wizycie (nie zajmuje kratki z rabatem).</div>` : ''}
        ${c.cards_completed ? `<div class="row"><span class="small">Ukończone karty</span><span>${c.cards_completed}</span></div>` : ''}
        ${c.note ? `<div class="hint">${esc(c.note)}</div>` : ''}
        <button class="btn btn--ghost btn--sm" id="editBtn">Edytuj dane</button>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px" id="incBox" hidden></section>
      <section style="display:flex;flex-direction:column;gap:10px" id="upBox">
        <span class="eyebrow eyebrow--gold">Nadchodzące wizyty</span>
        <div class="panel panel--tight"><p class="small" style="padding:12px 0;margin:0">Sprawdzam plan…</p></div>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">Historia wizyt (odbyte)</span>
        <div class="panel panel--tight" id="visitHistory"><p class="small">Wczytuję historię…</p></div>
      </section>
      <button class="btn btn--danger btn--sm" id="delBtn" style="align-self:center">Usuń kartę</button>`);

    const svc = () => { const el = $('#svc'); return el ? el.value : ''; };
    const updateVisitModes = () => {
      const voucher = vPlan || Rules.isVoucher(svc());
      const packageVisit = (Rules.pkgFromService(svc()) || auto)?.type === 'visit';
      $('#vVisit').hidden = full || !voucher;
      const stamp = sheetIn.querySelector('[data-mode="stamp"]');
      const purchase = sheetIn.querySelector('[data-mode="package_buy"]');
      const packageSession = sheetIn.querySelector('[data-mode="package_visit"]');
      if (stamp) stamp.hidden = !!voucher || packageVisit;
      if (purchase) purchase.hidden = !!voucher || packageVisit;
      packageSession.hidden = !!voucher;
    };
    if ($('#svc')) $('#svc').addEventListener('change', updateVisitModes);
    updateVisitModes();
    sheetIn.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => record(b.dataset.mode, svc(), b)));
    on('#newCardBtn', async () => { try { current = await Api.startNewCard(c.id); toast('Nowa karta: ' + c.name + '. Teraz zapisz dzisiejszą wizytę.'); renderCard(); } catch (e) { fail(e); } });
    on('#undoBtn', async () => {
      if (!(await UI.ask('Cofnąć ostatnią pieczątkę? Klientka: ' + c.name + '.', 'Cofnij'))) return;
      try { current = await Api.removeStamp(c.id); toast('Cofnięto pieczątkę (' + current.stamps + '/10).'); renderCard(); } catch (e) { fail(e); }
    });
    on('#bdayBtn', async () => {
      try { current = await Api.useBirthday(c.id, svc(), currentPlan); current = (await Api.getCard(c.id).catch(() => null)) || current; currentPlan = null; toast('Rabat urodzinowy −20% zapisany: ' + c.name + '.', 'reward'); renderCard(); if (c.referred_by_name && !appVisits(c).length) refReward(c); } catch (e) { fail(e); }
    });
    document.querySelectorAll('[data-plan-btn]').forEach((b) => b.addEventListener('click', () => {
      const o = +b.dataset.planBtn;
      openPlanAdd(c, Rules.dayPL(o), svc(), true);
    }));
    on('#cardRebookBtn', () => {
      const lastVisit = Rules.rituals(c.visits).find((v) => v.service);
      openPlanAdd(c, Rules.dayPL(0), currentPlanSvc || lastVisit?.service, true, true);
    });
    on('#editBtn', () => openEdit());
    on('#refSetBtn', () => { $('#refSetBtn').hidden = true; $('#refSetBox').hidden = false; $('#refSetQ').focus(); });
    bindRefSet(c);
    loadVisitHistory(c);
    fillUpcoming(c);
    on('#delBtn', async () => {
      if (!(await UI.ask('Usunąć kartę: ' + c.name + '? Tego nie da się cofnąć.', 'Usuń'))) return;
      try { await Api.deleteCard(c.id); toast('Usunięto kartę.'); closeSheet(); } catch (e) { fail(e); }
    });
    on('#linkQrBtn', () => {
      const box = $('#linkQr');
      box.hidden = !box.hidden;
      box.innerHTML = box.hidden ? '' : `<div class="qr-card">${UI.qrSvg(linkFor(c), { label: 'Kod do połączenia karty z aplikacją' })}<span class="small" style="color:#5C4A24;text-align:center">Klientka skanuje ten kod aparatem w swoim telefonie i dodaje kartę do ekranu telefonu.</span></div>`;
    });
    on('#printBtn', () => printCard(c));
    if (!hasApp(c)) (instStats ? Promise.resolve() : fetchInstallStats()).then(() => { if (current === c) fillWhy(c); });
    loadIncidents(c);
    $('#smsBtn').setAttribute('href', smsHref(c));
    const smsOk = $('#smsOk');
    if (c.phone) Api.smsConsent(c.id).then((ok) => { smsOk.checked = !!ok; $('#smsOkRow').hidden = false; }).catch(() => {});
    smsOk.addEventListener('change', async () => {
      try { await Api.setSmsConsent(c.id, smsOk.checked); toast(smsOk.checked ? 'Zapisano zgodę na SMS.' : 'Bez SMS dla tej karty.'); }
      catch (e) { smsOk.checked = !smsOk.checked; fail(e); }
    });
    fillReviewLog(c);
    const revDone = $('#reviewDone');
    Api.reviewDone(c.id).then((ok) => { revDone.checked = !!ok; $('#reviewRow').hidden = false; $('#reviewQuietRow').hidden = !!ok; }).catch(() => {});
    revDone.addEventListener('change', async () => {
      try { await Api.setReviewDone(c.id, revDone.checked); toast(revDone.checked ? 'Zapisano: opinia wystawiona.' : 'Prośby o opinię znów włączone.'); if (revDone.checked) { const fresh = await Api.getCard(c.id).catch(() => null); if (fresh && fresh.stamps !== c.stamps) { current = fresh; const quiet = $('#reviewQuiet') && $('#reviewQuiet').checked; if (!quiet) Api.notifyStamp(c.id, fresh.stamps, 'thanks').catch(() => {}); toast('Dopisano pieczątkę za opinię: ' + c.name + ' (' + fresh.stamps + '/10)' + (quiet ? ', bez powiadomienia.' : '.')); renderCard(); } } }
      catch (e) { revDone.checked = !revDone.checked; fail(e); }
    });
  }

  // Opinia w Google: na jakim rytuale klientka była przed prośbą, kliknięciem i pieczątką za opinię.
  // Google nie pozwala wpisać usługi do opinii, więc to tylko podpowiedź dla mnie (np. przy odpowiedzi na opinię).
  async function fillReviewLog(c) {
    const box = sheetIn.querySelector('#reviewLog');
    if (!box || !Api.reviewHistory) return;
    let h;
    try { h = await Api.reviewHistory(c.id); } catch (e) { return; } // baza jeszcze bez opinie-usluga.sql
    if (!h || current !== c) return;
    const when = (iso) => { const d = new Date(iso); return UI.fmtShort(iso) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const svc = (s) => s ? '<span class="gold">' + esc(s) + '</span>' : '<span style="color:var(--muted)">rytuał nieznany</span>';
    const rows = [];
    (h.requests || []).slice(0, 4).forEach((r) => rows.push(`<span class="small">${r.step === 1 ? 'Prośba o opinię' : 'Przypomnienie o opinii'} ${esc(when(r.sent_at))} (${[r.push && 'push', r.sms && 'SMS'].filter(Boolean).join(' + ') || '—'}) · ${svc(r.service)}</span>`));
    if (h.clicked_at) rows.push(`<span class="small">Kliknęła „Zostaw opinię w Google” ${esc(when(h.clicked_at))} · po rytuale ${svc(h.clicked_service)}</span>`);
    if (h.done_at || h.stamp_at) rows.push(`<span class="small">${h.stamp_at ? 'Pieczątka za opinię ' + esc(when(h.stamp_at)) : 'Opinia oznaczona ' + esc(when(h.done_at))} · po rytuale ${svc(h.done_service)}</span>`);
    if (!rows.length) return;
    box.innerHTML = '<span class="small strong">Opinia w Google: na jakim rytuale była</span>' + rows.join('');
    box.hidden = false;
  }

  // Nadchodzące wizyty klientki: z planu dnia (wpisane w panelu, potwierdzone prośby i Booksy) na najbliższe 2 miesiące.
  async function fillUpcoming(c) {
    const box = sheetIn.querySelector('#upBox');
    if (!box) return;
    const today = Rules.dayPL(0), now = Date.now();
    let list;
    try {
      const plan = await Api.planRange(today, Rules.dayPL(UPCOMING_AHEAD));
      list = (plan || []).filter((p) => String(p.card_id) === String(c.id) && p.status === 'planned' &&
        (p.day > today || !p.start_at || new Date(p.start_at).getTime() > now - 2 * 3600e3));
    } catch (e) { list = null; }
    if (!current || current.id !== c.id || !sheetIn.contains(box)) return;
    const hhmm = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
    const when = (p) => (p.day === today ? 'dziś' : p.day === Rules.dayPL(1) ? 'jutro' : new Date(p.day + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' }));
    const inner = list === null ? '<p class="small" style="padding:12px 0;margin:0">Nie udało się sprawdzić planu. Odśwież panel.</p>'
      : !list.length ? '<p class="small" style="padding:12px 0;margin:0">Brak umówionych wizyt w najbliższych 2 miesiącach.</p>'
      : list.map((p) => `<div class="list-row"><span>${esc(p.service || 'Rytuał')}${p.booking_id ? ' <span class="tag">Booksy</span>' : ''}</span><span class="strong gold" style="white-space:nowrap">${esc(when(p))}${p.start_at ? ' · ' + esc(hhmm(p.start_at)) : ''}</span></div>`).join('');
    box.querySelector('.panel').innerHTML = inner;
    if (list && list.length) {
      const tags = sheetIn.querySelector('#cardTags');
      if (tags && !tags.querySelector('[data-up-tag]')) tags.insertAdjacentHTML('beforeend', `<span class="tag tag--solid" data-up-tag>umówiona: ${esc(when(list[0]))}${list[0].start_at ? ' ' + esc(hhmm(list[0].start_at)) : ''}</span>`);
    }
  }

  async function loadVisitHistory(c) {
    const box = $('#visitHistory');
    const visits = await Api.cardVisits(c.id).catch(() => c.visits || []);
    if (!box || !sheetIn.contains(box)) return;
    showVisitHistory(c, box, visits);
  }

  function showVisitHistory(c, box, visits) {
    const rows = visits.map((v) => {
      const manual = v.package_kind_override;
      const kind = Rules.pkgKind(v) || (manual === 'ordinary' ? 'stamp' : v.kind);
      const label = manual === 'package_buy' ? 'Pierwsza wizyta z pakietu' : MODE_LABEL[kind] || kind;
      const withoutStamp = ['package_visit', 'birthday', 'booksy'].includes(v.kind) || (v.kind === 'voucher' && !v.voucher_stamp);
      const created = UI.fmtShort(v.created_at);
      const editable = v.id != null && Rules.canCorrectVisitPackage(v);
      return `<div class="list-row" style="flex-wrap:wrap;gap:6px 12px">
        <span style="min-width:0;overflow-wrap:anywhere">${esc(label)}${v.service ? ' · ' + esc(v.service) : ''}
          ${v.kind === 'booksy' && kind !== 'booksy' ? ' <span class="tag">Booksy</span>' : ''}
          ${v.discount ? ' <span class="tag tag--solid">−' + esc(v.discount) + '%</span>' : ''}${withoutStamp ? ' <span class="tag">bez pieczątki</span>' : ''}</span>
        <span class="small">${esc(created)}</span>
        ${editable ? `<button type="button" class="linkbtn" style="min-height:44px" data-edit-history="${esc(v.id)}" aria-label="Edytuj wizytę ${esc(created)}">Edytuj</button>` : ''}
      </div>`;
    });
    box.innerHTML = rows.join('') || '<p class="small">Brak wizyt.</p>';
    box.querySelectorAll('[data-edit-history]').forEach((button) => button.addEventListener('click', () => {
      const visit = visits.find((v) => String(v.id) === button.dataset.editHistory);
      if (visit) openVisitCorrection(c, box, button, visit);
    }));
    fillPkg(c, visits);
  }

  function openVisitCorrection(c, box, button, visit) {
    box.querySelector('form[data-visit-correction]')?.remove();
    button.closest('.list-row').insertAdjacentHTML('beforeend', `<form class="panel" data-visit-correction style="flex-basis:100%">
      <div class="field"><label for="historyKind">Rodzaj odbytej wizyty</label><select class="input" id="historyKind">
        <option value="">Rozpoznawaj automatycznie</option>
        <option value="ordinary">Pojedynczy rytuał</option>
        <option value="package_visit">Kolejna wizyta z pakietu</option>
        <option value="package_buy">Pierwsza wizyta z pakietu</option>
      </select></div>
      <div class="field" id="historySizeField" hidden><label for="historySize">Liczba wizyt w pakiecie</label>
        <input class="input" id="historySize" type="number" min="2" max="50" step="1" inputmode="numeric" value="${esc(visit.package_size_override || visit.package_size || '')}"></div>
      <p class="small" style="margin:0">Korekta aktualizuje licznik pakietu. Zapisane pieczątki, data i rytuał pozostają bez zmian.</p>
      <p class="error" role="alert" id="historyErr" hidden></p>
      <div class="btn-row"><button type="submit" class="btn btn--gold">Zapisz korektę</button><button type="button" class="btn btn--ghost" id="cancelHistoryEdit">Anuluj</button></div>
    </form>`);
    const form = box.querySelector('form[data-visit-correction]');
    const kind = form.querySelector('#historyKind');
    const size = form.querySelector('#historySize');
    kind.value = visit.package_kind_override || '';
    const toggleSize = () => {
      size.required = kind.value === 'package_buy';
      form.querySelector('#historySizeField').hidden = !size.required;
    };
    kind.addEventListener('change', toggleSize);
    toggleSize();
    kind.focus();
    form.querySelector('#cancelHistoryEdit').addEventListener('click', () => { form.remove(); button.focus(); });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const err = form.querySelector('#historyErr');
      const buttons = box.querySelectorAll('button');
      buttons.forEach((b) => { b.disabled = true; });
      err.hidden = true;
      try {
        const visits = await Api.correctVisitPackage(c.id, visit.id, kind.value || null, size.required ? size.valueAsNumber : null);
        if (sheetIn.contains(box)) showVisitHistory(c, box, visits);
        toast('Zapisano korektę wizyty.');
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
        buttons.forEach((b) => { b.disabled = false; });
      }
    });
  }

  // Pakiet klientki: ile rytuałów wykorzystała i kiedy (to samo widzi w aplikacji w zakładce „Pakiet”).
  async function fillPkg(c, vs) {
    const render = ++packageRender;
    const box = sheetIn.querySelector('#pkgBox');
    if (Api.cardPlanned && (!pkgPlanned || pkgPlanned.id !== c.id)) pkgPlanned = { id: c.id, list: (await Api.cardPlanned(c.id).catch(() => null)) || [] };
    const pl = pkgPlanned && pkgPlanned.id === c.id ? pkgPlanned.list : [];
    if (!box || !sheetIn.contains(box) || !current || current.id !== c.id || render !== packageRender) return;
    const all = Rules.packages(vs, pl);
    // otwarte z planu: pokaż pakiet, do którego należy ta wizyta (np. ostatnia ze starego pakietu, a nie nowy)
    const p = (currentPlan && all.find((x) => x.planned.some((u) => String(u.id) === String(currentPlan)))) || all[0];
    const lastAt = p && p.used.length ? new Date(p.used[p.used.length - 1].at) : 0;
    if (!p || (p.done && !p.planned.length && Date.now() - lastAt > 30 * 864e5)) { box.hidden = true; return; }
    const n = p.used.length;
    const canSize = p.boughtAt && !p.fromShop && !p.fromBooksy && !p.manualStart;
    const hm = (u) => u.start_at ? new Date(u.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) : '';
    box.hidden = false;
    box.innerHTML = `
      <div class="row"><span class="eyebrow eyebrow--gold">${p.done ? 'Pakiet wykorzystany' : 'Pakiet'}</span><span class="strong gold">${p.size ? n + ' / ' + p.size : n + ' ' + UI.plural(n, 'rytuał', 'rytuały', 'rytuałów')}</span></div>
      ${p.service ? `<span class="small">${esc(p.service)}${p.boughtAt ? (p.manualStart ? ' · pierwsza wizyta ' : ' · kupiony ') + esc(UI.fmtShort(p.boughtAt)) : ''}</span>` : ''}
      ${p.size ? `<span class="strong gold">${p.done ? 'Wykorzystane wszystkie ' + p.size : 'Wykorzystane ' + n + ' z ' + p.size + ' · ' + UI.plural(p.left, 'został', 'zostały', 'zostało') + ' ' + p.left}</span>` : ''}
      ${p.fromBooksy || p.buyPlannedAt ? '<span class="small">Rozpoznany z nazwy usługi w Booksy.</span>' : ''}
      ${n ? `<div>${p.used.map((u, k) => `<div class="list-row"><span class="small">${k + 1}. ${esc(u.service && !/\d+\s*wizyt/i.test(u.service) ? u.service : 'Rytuał z pakietu')}</span><span class="small">${esc(UI.fmtDate(u.at))}</span></div>`).join('')}</div>` : p.planned.length ? '' : '<span class="small">Nie było jeszcze wizyty z tego pakietu.</span>'}
      ${p.planned.length ? `<div>${p.planned.map((u, k) => `<div class="list-row"><span class="small">${n + k + 1}. umówiona${k === 0 && p.buyPlannedAt && !n ? ' · zakup pakietu' : ''}</span><span class="small gold">${esc(UI.fmtDate(u.at))}${u.start_at ? ' ' + esc(hm(u)) : ''}</span></div>`).join('')}</div>` : ''}
      ${canSize && !p.size ? `<span class="small gold">Ile rytuałów ma ten pakiet? Klientka zobaczy w aplikacji, ile jej zostało.</span>
        <div class="btn-row">${[3, 5, 10].map((k) => `<button class="btn btn--line btn--sm" data-pkg-size="${k}">${k}</button>`).join('')}<button class="btn btn--ghost btn--sm" data-pkg-size="0">Inna</button></div>` : ''}
      ${canSize && p.size ? '<button class="linkbtn" data-pkg-size="0" style="align-self:flex-start">Zmień liczbę rytuałów w pakiecie</button>' : ''}`;
    box.querySelectorAll('[data-pkg-size]').forEach((b) => b.addEventListener('click', async () => {
      let k = +b.dataset.pkgSize;
      if (!k) { k = parseInt(prompt('Ile rytuałów ma pakiet?', p.size || ''), 10); if (!k) return; }
      try { fillPkg(c, await Api.setPackageSize(c.id, k)); toast('Zapisano: pakiet ' + k + ' ' + UI.plural(k, 'rytuał', 'rytuały', 'rytuałów') + '.'); }
      catch (e) { fail(/could not find the function|schema cache/i.test(e.message || '') ? new Error('Najpierw uruchom w Supabase plik pakiety-i-historia.sql.') : e); }
    }));
  }

  function on(sel, fn) { const el = sheetIn.querySelector(sel); if (el) el.addEventListener('click', fn); }

  // historia odwołań w karcie: automatycznie z Booksy, aplikacji i planu + ręczne wpisy (starsza historia)
  async function loadIncidents(c) {
    let r = null;
    try { r = await Api.incidentsCard(c.id); } catch (e) { r = null; }
    const box = sheetIn.querySelector('#incBox');
    if (!r || !box || current !== c) return; // baza jeszcze bez historii odwołań albo karta już zamknięta
    const list = r.list || [], risk = r.risk || [];
    box.hidden = false;
    box.innerHTML = `
      <span class="eyebrow">Historia odwołań</span>
      ${risk.length ? `<div class="hint hint--error" style="display:flex;flex-direction:column;gap:4px"><span class="strong">Następna wizyta z zadatkiem 50% (regulamin, pkt 5)</span>${risk.map((x) => `<span class="small" style="color:var(--text)">${esc(riskReason(x))}</span>`).join('')}</div>` : ''}
      <div class="panel panel--tight">${list.length ? list.map((i) => `<div class="list-row"><span>${esc(INC_KIND[i.kind] || i.kind)}${i.service ? ' · ' + esc(i.service) : ''} <span class="small">· ${esc(INC_SRC[i.source] || i.source)}${i.note ? ' · ' + esc(i.note) : ''}</span></span><span style="display:flex;align-items:center;gap:6px;white-space:nowrap">${esc(new Date(i.at).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Warsaw' }))}<button class="linkbtn" data-inc-del="${i.id}" aria-label="Usuń wpis" style="min-height:30px;padding:0 4px">×</button></span></div>`).join('') : '<p class="small" style="padding:12px 0;margin:0">Brak odwołań. Tak trzymać!</p>'}</div>
      <button class="btn btn--ghost btn--sm" id="incAddBtn">+ Dopisz odwołanie albo nieobecność</button>`;
    box.querySelector('#incAddBtn').addEventListener('click', () => openIncidentAdd(c));
    box.querySelectorAll('[data-inc-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await UI.ask('Usunąć ten wpis z historii odwołań?', 'Usuń'))) return;
      try { await Api.incidentDelete(+b.dataset.incDel); toast('Usunięto wpis.'); loadIncidents(c); } catch (e) { fail(e); }
    }));
  }

  function openIncidentAdd(c) {
    const back = c;
    openSheet(`${bar('Dopisz do historii odwołań')}
      <p class="lead" style="margin-top:-8px">${esc(c.name)}</p>
      <form class="panel" id="incForm" novalidate>
        <div class="field"><label for="incDay">Dzień wizyty</label><input class="input" id="incDay" type="date" min="2025-01-01" max="${Rules.dayPL(0)}" value="${Rules.dayPL(0)}"></div>
        <span class="eyebrow">Co się stało?</span>
        <label class="check"><input type="radio" name="incKind" value="late" checked> <span>Odwołała później niż 24 h przed wizytą</span></label>
        <label class="check"><input type="radio" name="incKind" value="noshow"> <span>Nie przyszła bez uprzedzenia</span></label>
        <label class="check"><input type="radio" name="incKind" value="cancel"> <span>Odwołała wcześniej niż 24 h przed wizytą</span></label>
        <div class="field"><label for="incNote">Notatka (opcjonalnie)</label><input class="input" id="incNote" maxlength="200" placeholder="np. telefon rano w dniu wizyty"></div>
        <p class="small" style="margin:0">Regulamin liczy dwie nieodbyte wizyty w roku kalendarzowym oraz dwa odwołania pod rząd.</p>
        <p class="error" id="incErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit">Zapisz</button>
      </form>`);
    $('#incForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const kind = (sheetIn.querySelector('input[name="incKind"]:checked') || {}).value;
      try {
        await Api.incidentAdd(back.id, $('#incDay').value, kind, $('#incNote').value);
        toast('Zapisano w historii odwołań.');
        current = back; renderCard();
      } catch (ex) { const el = $('#incErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }

  async function record(mode, service, btn) {
    const c = current;
    const n = c.stamps + 1;
    btn.disabled = true;
    try {
      const auto = currentPlan ? Rules.pkgFromService(currentPlanSvc) : null;
      current = await Api.recordVisit(c.id, mode, service, currentPlan);
      // zakup pakietu z Booksy („… 3 wizyty”): liczba rytuałów zapisuje się sama
      if (mode === 'package_buy' && auto && auto.size && Api.setPackageSize) await Api.setPackageSize(c.id, auto.size).catch(() => {});
      pkgPlanned = null;
      current = (await Api.getCard(c.id).catch(() => null)) || current; // pieczątki za polecenie dopisuje baza
      if (mode !== 'package_visit') Api.notifyStamp(c.id, current.stamps).catch(() => {});
      if (service) lastService = service;
      currentPlan = null;
      currentPlanSvc = '';
      const first = c.name.split(' ')[0];
      if (mode === 'package_visit') toast('Zapisano wizytę z pakietu (bez pieczątki).');
      else if (mode === 'voucher') toast('Zapisano wizytę z vouchera i dodano pieczątkę (' + n + '/10).');
      else if (mode === 'stamp' && c.ref_welcome && n !== 5 && n !== 10) toast('Pierwszy rytuał z polecenia ' + first + ': nalicz rabat −10%.', 'reward');
      else if (n === 5) toast('5. rytuał ' + first + ': nalicz rabat −15%.', 'reward');
      else if (n === 10) toast('10. rytuał ' + first + ': nalicz rabat −30%.', 'reward');
      else toast('Dodano pieczątkę: ' + c.name + ' (' + n + '/10).');
      renderCard(mode === 'package_visit' ? null : n);
      if (c.referred_by_name && !appVisits(c).length) refReward(c);
    } catch (e) { btn.disabled = false; fail(e); }
  }

  // pierwsza wizyta koleżanki z polecenia: baza dodała pieczątkę polecającej; pokaż komu i wyślij jej powiadomienie
  // polecenie dopisane ręcznie, gdy karta powstała bez linku polecającego (np. z rezerwacji Booksy)
  function bindRefSet(c) {
    const q = $('#refSetQ');
    if (!q) return;
    let timer;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      const text = q.value.trim();
      timer = setTimeout(async () => {
        const box = $('#refSetList');
        if (!box) return;
        if (text.length < 3) { box.innerHTML = ''; return; }
        let list = [];
        try { list = (await Api.listCards(text)).filter((x) => x.id !== c.id).slice(0, 5); } catch (ex) { /* bez podpowiedzi */ }
        if (!box.isConnected || q.value.trim() !== text) return;
        box.innerHTML = list.length ? '<div class="panel panel--tight" style="background:var(--bg)">' + list.map((x) => `
          <div class="client"><button class="client__main" data-refpick="${esc(x.id)}">
            <span class="avatar">${esc(UI.initials(x.name))}</span>
            <span><span class="client__name">${esc(x.name)}</span><span class="client__meta">${x.stamps} / 10${x.phone ? ' · ' + esc(x.phone) : ''}</span></span>
          </button></div>`).join('') + '</div>' : '<p class="small" style="margin:0">Nie znalazłam takiej karty.</p>';
        box.querySelectorAll('[data-refpick]').forEach((b) => b.addEventListener('click', async () => {
          const r = list.find((x) => x.id === b.dataset.refpick);
          const visited = (c.visits || []).some((v) => ['stamp', 'package_buy', 'package_visit', 'voucher', 'birthday'].includes(v.kind));
          const msg = c.name + ' przyszła z polecenia: ' + r.name + '?' + (visited
            ? ' Pierwsza wizyta już była, więc ' + r.name.split(/\s+/)[0] + ' dostanie pieczątkę za polecenie od razu.'
            : ' Pierwszy pojedynczy rytuał dostanie −10%, a ' + r.name.split(/\s+/)[0] + ' pieczątkę po tej wizycie.');
          if (!(await UI.ask(msg, 'Tak, przypisz'))) return;
          try {
            const res = await Api.setReferral(c.id, r.id);
            current = (await Api.getCard(c.id).catch(() => null)) || current;
            loadRefs().catch(() => {});
            renderCard();
            if (res && res.result === 'rewarded') {
              if (res.referrer_bonus > 0) await UI.ask('Polecenie zapisane. ' + res.referrer_name + ' ma teraz w kolejce rytuał z rabatem, więc pieczątka za polecenie dopisze się sama po jej najbliższej wizycie.', 'OK', true);
              else { Api.notifyStamp(res.referrer_id, res.referrer_stamps).catch(() => {}); await UI.ask('Polecenie zapisane. Pieczątka za polecenie jest już na karcie: ' + res.referrer_name + ' (' + res.referrer_stamps + '/10), dostała powiadomienie.', 'OK', true); }
            } else toast('Polecenie zapisane: ' + c.name + ' ma −10% na pierwszy rytuał.', 'reward');
          } catch (e) { fail(e); }
        }));
      }, 250);
    });
  }

  async function refReward(c) {
    await loadRefs();
    const r = refs.find((x) => x.id === c.id);
    if (!r || !r.referrer_id) return;
    const head = c.name + ' była pierwszy raz. Poleciła ją ' + r.referrer_name + '. ';
    if (r.referrer_bonus > 0) {
      await UI.ask(head + 'Polecająca ma teraz w kolejce rytuał z rabatem, więc pieczątka za polecenie dopisze się sama po jej najbliższej wizycie.', 'OK', true);
    } else {
      Api.notifyStamp(r.referrer_id, r.referrer_stamps).catch(() => {});
      await UI.ask(head + 'Pieczątka za polecenie jest już dodana na jej karcie (' + r.referrer_stamps + '/10) i dostała powiadomienie.', 'OK', true);
    }
  }

  // Krótkie linki do filmów z instrukcją (strony iphone/ i android/ w tej aplikacji).
  const HOWTO = () => appUrl().replace(/^https?:\/\//, '');
  function smsText(c) {
    const stamps = c.stamps > 0 ? ' (' + c.stamps + '/10 pieczątek)' : '';
    return 'Dzień dobry, ' + c.name.split(' ')[0] + '! Twoja karta rytuałów' + stamps + ': ' + linkFor(c) +
      '\nOtwórz ją i dodaj do ekranu telefonu. Film, jak to zrobić:\niPhone: ' + HOWTO() + 'iphone\nAndroid: ' + HOWTO() + 'android\nJustyna';
  }
  function smsHref(c) {
    const num = (c.phone || '').replace(/[^\d+]/g, '');
    return 'sms:' + num + '?&body=' + encodeURIComponent(smsText(c));
  }

  function printCard(c) {
    $('#printCard').innerHTML = `
      <img class="logo" src="img/logo.png" alt="">
      <h3>Karta rytuałów</h3>
      ${UI.qrSvg('TCTD:' + c.code, { bg: '#ffffff' })}
      <p><b>${esc(c.name)}</b> · karta ${esc(c.code)}</p>
      <p>5. rytuał −15% · 10. rytuał −30% · w dniu urodzin −20%</p>
      <p>Pokaż ten kod przy każdej wizycie.</p>
      <p>${esc(CFG.PHONE)} · ${esc(CFG.ADDRESS)}</p>`;
    setTimeout(() => window.print(), 300);
  }

  // ---------- edycja / nowa karta ----------
  // Pieczątki z papierowej karty można ustawić przy nowej karcie albo na karcie bez żadnej wizyty w aplikacji.
  const canTransfer = (c) => !c.cards_completed && !appVisits(c).length;
  const stampsField = (n) => `<div class="field"><label for="fStamps">Pieczątki przeniesione z papierowej karty</label><select class="input" id="fStamps">${Array.from({ length: 10 }, (_, i) => `<option value="${i}"${i === n ? ' selected' : ''}>${i}</option>`).join('')}</select></div>`;
  function cardForm(c, isNew) {
    return `
      <form class="panel" id="cardForm" novalidate>
        ${isNew ? '<span class="eyebrow eyebrow--gold">Karta prowadzona przez studio</span><p class="small" style="margin:0">Dla klientki, która nie chce lub nie może pobrać aplikacji. Pieczątki dodajesz tutaj. Możesz jej wydrukować kartę z kodem albo wysłać SMS. Gdy kiedyś otworzy link z SMS-a, karta połączy się z aplikacją.</p>' : ''}
        <div class="field"><label for="fName">Imię i nazwisko</label><input class="input" id="fName" value="${esc(c.name || '')}" placeholder="np. Halina Mazur" autocomplete="off"></div>
        <div class="field"><label for="fPhone">Telefon (do SMS)</label><input class="input" id="fPhone" type="tel" value="${esc(c.phone || '')}" placeholder="np. 600 000 000" autocomplete="off"></div>
        <div class="field"><label for="fEmail">E-mail (opcjonalnie, do voucherów i e-paragonów)</label><input class="input" id="fEmail" type="email" inputmode="email" value="${esc(c.email || '')}" placeholder="np. anna@example.com" autocomplete="off"></div>
        <div class="field"><span class="label" id="fBdayL">Data urodzin (do rabatu −20%)</span>
          <div class="split" role="group" aria-labelledby="fBdayL"><select class="input" id="fDay" aria-label="Dzień">${UI.dayOptions(c.bday_day)}</select><select class="input" id="fMonth" aria-label="Miesiąc">${UI.monthOptions(c.bday_month)}</select></div></div>
        ${isNew ? stampsField(0) : (canTransfer(c) ? stampsField(c.stamps || 0) : '') + `<div class="field"><label for="fNote">Notatka (widzi tylko studio)</label><textarea class="input" id="fNote">${esc(c.note || '')}</textarea></div>`}
        <p class="error" id="fErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit">${isNew ? 'Załóż kartę' : 'Zapisz zmiany'}</button>
      </form>`;
  }
  function readForm() {
    const day = +$('#fDay').value || null, month = +$('#fMonth').value || null;
    const f = { name: $('#fName').value.trim(), phone: $('#fPhone').value.trim(), email: $('#fEmail').value.trim().toLowerCase(), day, month };
    if (f.name.length < 2) throw new Error('Wpisz imię i nazwisko.');
    if (f.email && !EMAIL_RE.test(f.email)) throw new Error('Sprawdź adres e-mail.');
    if (!UI.validBday(day, month)) throw new Error('Sprawdź datę urodzin (dzień i miesiąc).');
    return f;
  }
  function openNewCard() {
    openSheet(bar('Nowa klientka') + cardForm({}, true));
    $('#fName').focus();
    $('#cardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const f = readForm();
        f.stamps = +$('#fStamps').value || 0;
        current = await Api.createStudioCard(f);
        toast('Założono kartę: ' + current.name + '.');
        renderCard();
      } catch (ex) { const el = $('#fErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }
  function openEdit() {
    const c = current;
    openSheet(bar('Edytuj dane') + cardForm(c, false));
    const back = sheetIn.querySelector('[data-close]');
    const fresh = back.cloneNode(true);
    back.replaceWith(fresh);
    fresh.addEventListener('click', () => renderCard());
    $('#cardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const f = readForm();
        f.note = $('#fNote').value.trim();
        current = await Api.updateCard(c.id, f);
        const st = $('#fStamps');
        if (st && +st.value !== (c.stamps || 0)) current = await Api.transferStamps(c.id, +st.value);
        toast('Zapisano zmiany.');
        renderCard();
      } catch (ex) { const el = $('#fErr'); el.textContent = ex.message; el.hidden = false; }
    });
  }

  // ---------- sprzedaż vouchera ----------
  // Panel tworzy opłacone zamówienie w sklepie (przez funkcję sprzedaz-vouchera),
  // a sklep sam drukuje paragon i wysyła voucher e-mailem.
  // BLIK (kod przez PayU) i BLIK na telefon (przelew) rozdziela Gotówka, żeby się nie myliły.
  // Wartości dla sklepu: blik = kod BLIK przez PayU, blik_telefon = przelew na telefon, opłacony od razu.
  const PAY = [['blik', 'BLIK'], ['gotowka', 'Gotówka'], ['blik_telefon', 'BLIK na telefon']];
  const PAY_LABEL = { blik: 'BLIK kodem (PayU)', gotowka: 'gotówka', blik_telefon: 'BLIK na telefon', karta: 'karta' };
  const BLIK_PHONE = CFG.BLIK_PHONE || CFG.PHONE;
  const RECEIPT = {
    pending: 'w trakcie',
    waiting_payment: 'czeka na płatność BLIK',
    queued: 'paragon w kolejce',
    sent: 'paragon wysłany do drukarki',
    confirmed: 'paragon wydrukowany ✅',
    error: 'błąd paragonu',
    failed: 'sprzedaż nieudana'
  };
  const zl = (n) => Number(n || 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł';
  const stampWord = (n) => n + ' ' + UI.plural(n, 'pieczątka', 'pieczątki', 'pieczątek');

  // Listy ze sklepu (rytuały, vouchery) w tej samej kolejności i sekcjach co w Wolnym Okienku.
  // Sklep zwraca produkty w swojej kolejności, więc układam je po słowach w nazwie.
  // Reguły sprawdzam po kolei (Master Kobido przed zwykłym Kobido), a pos to miejsce na liście.
  const SHOP_ORDER = [
    ['Twarz i naturalny lifting', [[/master\s*kobido/i, 1], [/kobido\s*start/i, 10], [/kobido\s*rytua/i, 11], [/kobido\s*transform/i, 12],
      [/kobido/i, 0], [/seikao/i, 2], [/żuchw/i, 3]]],
    ['Rytuały holistyczne', [[/head\s*spa/i, 0], [/access\s*bars/i, 1], [/refleks/i, 2]]],
    ['Ciało i relaks', [[/aromat.*60/i, 2], [/aromat.*90/i, 3], [/relaksacyjn.*60/i, 0], [/relaksacyjn.*90/i, 1], [/świec/i, 4], [/głow/i, 5]]]
  ];
  function shopRank(name) {
    const n = String(name || '');
    for (let g = 0; g < SHOP_ORDER.length; g++) {
      const hit = SHOP_ORDER[g][1].find(([re]) => re.test(n));
      if (hit) return { group: g, pos: hit[1] };
    }
    return { group: SHOP_ORDER.length, pos: 0 };
  }
  // items: produkty ze sklepu, row: funkcja rysująca jeden przycisk. Zwraca HTML z nagłówkami sekcji.
  function groupedPicks(items, row) {
    const list = items.map((x, i) => ({ x, i, r: shopRank(x.name) }))
      .sort((a, b) => a.r.group - b.r.group || a.r.pos - b.r.pos || a.i - b.i);
    let html = '', last = null;
    list.forEach(({ x, r }) => {
      if (r.group !== last) {
        const title = r.group < SHOP_ORDER.length ? SHOP_ORDER[r.group][0] : 'Pozostałe';
        html += `<span class="picks__title">${esc(title)}</span>`;
        last = r.group;
      }
      html += row(x);
    });
    return html;
  }
  const newSale = () => ({ productId: null, qty: 1, payment: null, transferOk: false, card: null, name: '', email: '', phone: '' });
  let vouchers = null;
  let sale = newSale();
  let pollRun = 0;
  // Płatność BLIK w toku. Zapamiętana w telefonie, żeby po powrocie z PayU panel wiedział, co śledzić.
  const PENDING_KEY = 'tctd.blikPending';
  const pending = {
    get() { try { return JSON.parse(localStorage.getItem(PENDING_KEY)); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(v)); } catch (e) { /* bez zapamiętania */ } },
    clear() { try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* ignore */ } }
  };
  document.addEventListener('visibilitychange', () => {
    const p = pending.get();
    if (document.visibilityState === 'visible' && tab === 'sale' && p && $('#rStatus')) pollReceipt(p.order_id, true);
  });

  // ---------- paragon za rytuał ----------
  // Okno „Wystaw paragon”: rytuał, kwota, płatność i dane klientki. Sklep (fragment paragon-za-rytual.php)
  // tworzy opłacone zamówienie, a wtyczka eparagony.pl drukuje paragon i wysyła e-paragon na e-mail.
  const RC_PAY = [['gotowka', 'Gotówka'], ['blik_telefon', 'BLIK na telefon'], ['karta', 'Karta']];
  const RC_OFF = [[0, 'cena'], [15, '−15%'], [20, '−20%'], [30, '−30%']];
  let rituals = null;
  let rc = null;
  let rcPoll = 0;
  let rcPre = null;
  const newRc = () => ({ productId: null, off: 0, amount: '', payment: null, transferOk: false, name: '', email: '', phone: '', minus: 0 });
  const toAmount = (v) => { const n = Number(String(v).replace(',', '.').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
  const rcRitual = () => (rituals || []).find((r) => r.id === rc.productId) || null;

  // pre (nieobowiązkowe): { service, minus, alertId } = rytuał pomniejszony o zadatek; { deposit } = paragon za sam zadatek;
  // name, phone, card_id = dane klientki
  function openReceipt(pre) {
    rc = newRc();
    rcVType = null;
    rcPre = pre || null;
    openSheet(bar('Wystaw paragon') + `
      <div id="rcResult"></div>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">1 · Rytuał lub zadatek</span>
        <div id="rcList"><div class="spinner"></div></div>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">albo · Voucher</span>
        <div class="pay" id="rcVType" role="radiogroup" aria-label="Rodzaj vouchera">
          <button type="button" role="radio" data-vtype="rytual" aria-checked="false">Na rytuał</button>
          <button type="button" role="radio" data-vtype="kwota" aria-checked="false">Kwotowy</button>
          <button type="button" role="radio" data-vtype="pakiet" aria-checked="false">Na pakiet</button>
        </div>
        <div id="rcVouchers"></div>
      </section>
      <section id="rcRest" style="display:flex;flex-direction:column;gap:16px" hidden>
        <section style="display:flex;flex-direction:column;gap:10px">
          <span class="eyebrow">2 · Kwota</span>
          <div class="pay pay--four" id="rcOff" role="radiogroup" aria-label="Rabat">${RC_OFF.map(([v, l]) => `<button type="button" role="radio" data-off="${v}" aria-checked="false">${l}</button>`).join('')}</div>
          <div class="field"><label for="rcAmount">Do zapłaty (zł)</label><input class="input" id="rcAmount" inputmode="decimal" autocomplete="off"></div>
          <p class="small" id="rcOffInfo" style="margin:0"></p>
        </section>
        <section style="display:flex;flex-direction:column;gap:10px">
          <span class="eyebrow">3 · Płatność</span>
          <div class="pay" role="radiogroup" aria-label="Sposób płatności">${RC_PAY.map(([k, l]) => `<button type="button" role="radio" data-rcpay="${k}" aria-checked="false">${l}</button>`).join('')}</div>
          <div class="panel panel--tight" id="rcPayInfo" hidden></div>
        </section>
        <section style="display:flex;flex-direction:column;gap:10px">
          <span class="eyebrow">4 · Klientka</span>
          <div class="panel" style="gap:12px">
            <div class="field"><label for="rcName">Imię i nazwisko</label><input class="input" id="rcName" autocomplete="off" placeholder="np. Anna Kowalska"></div>
            <div id="rcHints"></div>
            <div class="field"><label for="rcEmail">E-mail (nieobowiązkowy, na niego przyjdzie e-paragon)</label><input class="input" id="rcEmail" type="email" inputmode="email" autocomplete="off"></div>
            <p class="small" style="margin:0">Bez e-maila paragon i tak wydrukuje się na kasie, tylko e-paragon nie pójdzie do klientki.</p>
            <div class="field"><label for="rcPhone">Telefon (nieobowiązkowy)</label><input class="input" id="rcPhone" type="tel" autocomplete="off"></div>
          </div>
        </section>
        <section class="panel panel--gold" style="gap:12px">
          <div class="row"><span class="eyebrow eyebrow--gold">Do zapłaty</span><span class="strong gold" id="rcTotal" style="font-size:22px">—</span></div>
          <p class="error" id="rcErr" role="alert" hidden></p>
          <button class="btn btn--gold" id="rcIssue" style="min-height:58px">Wystaw paragon</button>
        </section>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <div class="row"><span class="eyebrow">Ostatnie paragony za rytuały i zadatki</span><button class="linkbtn" id="rcReload" style="min-height:0;padding:0">Odśwież</button></div>
        <div class="panel panel--tight" id="rcHistory"><div class="spinner"></div></div>
      </section>`);
    sheetIn.querySelectorAll('[data-off]').forEach((b) => b.addEventListener('click', () => { rc.off = +b.dataset.off; setRcAmount(); }));
    sheetIn.querySelectorAll('[data-rcpay]').forEach((b) => b.addEventListener('click', () => { if (rc.payment !== b.dataset.rcpay) rc.transferOk = false; rc.payment = b.dataset.rcpay; updateRc(); }));
    $('#rcAmount').addEventListener('input', (e) => { rc.amount = e.target.value; rc.off = null; updateRc(); });
    [['#rcName', 'name'], ['#rcEmail', 'email'], ['#rcPhone', 'phone']].forEach(([sel, key]) => $(sel).addEventListener('input', (e) => { rc[key] = e.target.value; }));
    bindRcHints();
    $('#rcIssue').addEventListener('click', issueRc);
    $('#rcReload').addEventListener('click', () => loadRcHistory());
    sheetIn.querySelectorAll('[data-vtype]').forEach((b) => b.addEventListener('click', () => pickVType(b.dataset.vtype)));
    loadRituals().then(applyRcPre);
    loadRcHistory();
    if (rcPre) fillRcClient(rcPre);
  }

  // Vouchery w „Wystaw paragon”: trzy rodzaje.
  // Na rytuał i na pakiet: lista voucherów ze sklepu (ta sama co w „Sprzedaży vouchera”), wybór przenosi do sprzedaży.
  // Kwotowy: wariant „Dowolna kwota” z listy rytuałów (fragment paragon-za-rytual.php), kwotę wpisujesz tutaj.
  let rcVType = null;
  const vKind = (v) => /kwotow/i.test(v.name) ? 'kwota' : (v.stamps || /pakiet|\d+\s*wizyt/i.test(v.name)) ? 'pakiet' : 'rytual';
  const vHidden = (v) => /inpost|koperta|zadatek/i.test(v.name);
  function markVType() { sheetIn.querySelectorAll('[data-vtype]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.vtype === rcVType))); }

  async function pickVType(type) {
    rcVType = type;
    markVType();
    const box = $('#rcVouchers');
    if (!box) return;
    if (type === 'kwota') {
      const v = (rituals || []).find((r) => r.voucher);
      if (!v) { box.innerHTML = '<p class="error">Sklep nie zwrócił vouchera na dowolną kwotę. Sprawdź, czy fragment kodu „Paragon za rytuał” jest zaktualizowany.</p>'; return; }
      box.innerHTML = '<p class="small" style="margin:0">Wpisz kwotę vouchera niżej. Sklep wystawi paragon i wyśle voucher PDF na e-mail klientki, tak jak przy zakupie w sklepie.</p>';
      selectRc(v.id);
      const a = $('#rcAmount'); if (a) setTimeout(() => a.focus(), 300);
      return;
    }
    box.innerHTML = '<div class="spinner"></div>';
    if (!vouchers) {
      try { vouchers = await Api.vouchersList(); } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; return; }
    }
    if (!box.isConnected || rcVType !== type) return;
    const list = vouchers.filter((v) => !vHidden(v) && vKind(v) === type);
    box.innerHTML = !list.length ? '<p class="small">Sklep nie zwrócił takich voucherów.</p>' : '<div class="picks" role="list" aria-label="Voucher">' + groupedPicks(list, (v) => `
      <button type="button" class="pick" data-rcv="${v.id}">
        <span><span class="pick__name">${esc(v.name)}</span>${v.stamps ? '<span class="pick__meta">' + stampWord(v.stamps) + ' na karcie</span>' : ''}</span>
        <span class="pick__price">${zl(v.price)}</span>
      </button>`) + '</div><p class="small" style="margin:0">Po wybraniu przejdziesz do sprzedaży vouchera: płatność (także BLIK kodem), ilość i dane klientki. Sklep wystawi paragon i wyśle voucher PDF na e-mail.</p>';
    box.querySelectorAll('[data-rcv]').forEach((b) => b.addEventListener('click', () => goSellVoucher(+b.dataset.rcv)));
  }

  function goSellVoucher(productId) {
    const keep = rc ? { name: rc.name.trim(), email: rc.email.trim(), phone: rc.phone.trim() } : {};
    if (!pending.get()) {
      sale = newSale();
      sale.productId = productId;
      ['name', 'email', 'phone'].forEach((k) => { if (keep[k]) sale[k] = keep[k]; });
    } else sale.productId = productId;
    rcPoll++;
    closeSheet();
    tab = 'sale';
    renderHome();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function fillRcClient(pre) {
    const set = (key, sel, v) => { if (v && !rc[key]) { rc[key] = v; const el = $(sel); if (el) el.value = v; } };
    set('name', '#rcName', pre.name); set('phone', '#rcPhone', pre.phone);
    if (pre.card_id) { try { const c = await Api.getCard(pre.card_id); if (c && rc) set('email', '#rcEmail', c.email); } catch (e) { /* bez e-maila */ } }
  }

  function applyRcPre() {
    const pre = rcPre;
    if (!pre || !rituals || !$('#rcList')) return;
    const r = pre.deposit ? rituals.find((x) => x.deposit) : findRitual(rituals, pre.service);
    if (r) { const b = sheetIn.querySelector('[data-rc="' + r.id + '"]'); if (b) b.click(); }
    if (pre.deposit && r) { rc.amount = amountTxt(pre.deposit); setRcAmount(); }
    else if (pre.minus && r) { rc.minus = pre.minus; rc.off = 0; setRcAmount(); }
    else if (pre.minus) { rc.minus = pre.minus; updateRc(); }
  }

  async function loadRituals() {
    const box = $('#rcList');
    if (!box) return;
    if (!rituals) {
      try { rituals = await Api.ritualsList(); } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; return; }
    }
    if (!box.isConnected) return;
    if (!rituals.length) { box.innerHTML = '<p class="small">Sklep nie zwrócił żadnego rytuału.</p>'; return; }
    const rcRow = (r) => `
      <button type="button" class="pick" role="radio" data-rc="${r.id}" aria-checked="false">
        <span><span class="pick__name">${esc(r.name)}</span>${r.deposit ? '<span class="pick__meta">wpisujesz kwotę zadatku</span>' : ''}</span>
        <span class="pick__price">${r.deposit ? 'dowolna' : zl(r.price)}</span>
      </button>`;
    const plain = rituals.filter((r) => !r.voucher && !r.deposit);
    const deps = rituals.filter((r) => !r.voucher && r.deposit);
    box.innerHTML = '<div class="picks" role="radiogroup" aria-label="Rytuał">' + groupedPicks(plain, rcRow) +
      (deps.length ? '<span class="picks__title">Zadatek</span>' + deps.map(rcRow).join('') : '') + '</div>';
    box.querySelectorAll('[data-rc]').forEach((b) => b.addEventListener('click', () => {
      if (rcVType) { rcVType = null; markVType(); const vb = $('#rcVouchers'); if (vb) vb.innerHTML = ''; }
      selectRc(+b.dataset.rc);
    }));
  }

  // Zadatek i voucher kwotowy: kwota wpisywana ręcznie, bez rabatów.
  const rcFree = (r) => !!(r && (r.deposit || r.voucher));
  function selectRc(id) {
    const first = !rc.productId;
    const prev = rcRitual();
    const wasFree = rcFree(prev);
    rc.productId = id;
    const r = rcRitual();
    if (rcFree(r)) { rc.off = null; rc.minus = 0; if (!wasFree || prev.id !== r.id) rc.amount = ''; }
    else rc.off = rc.off == null || wasFree ? 0 : rc.off;
    setRcAmount();
    if (rcFree(r) && !first) { const a = $('#rcAmount'); if (a) a.focus(); }
    if (first) { $('#rcRest').hidden = false; $('#rcRest').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }

  function setRcAmount() {
    const r = rcRitual();
    if (r && !rcFree(r) && rc.off != null) rc.amount = Math.max(Math.round(r.price * (100 - rc.off)) / 100 - (rc.minus || 0), 0).toFixed(2).replace('.', ',');
    const el = $('#rcAmount'); if (el) el.value = rc.amount;
    updateRc();
  }

  function updateRc() {
    const r = rcRitual();
    sheetIn.querySelectorAll('[data-rc]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.rc === rc.productId)));
    sheetIn.querySelectorAll('[data-off]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.off === rc.off)));
    sheetIn.querySelectorAll('[data-rcpay]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rcpay === rc.payment)));
    const amount = toAmount(rc.amount);
    const t = $('#rcTotal'); if (t) t.textContent = r && amount ? zl(amount) : '—';
    const dep = rcFree(r);
    const vou = !!(r && r.voucher);
    const offBox = $('#rcOff'); if (offBox) offBox.hidden = dep;
    const lab = sheetIn.querySelector('label[for="rcAmount"]'); if (lab) lab.textContent = vou ? 'Kwota vouchera (zł)' : dep ? 'Kwota zadatku (zł)' : 'Do zapłaty (zł)';
    const info = $('#rcOffInfo');
    if (info) info.textContent = rc.minus && !dep ? (r ? 'Cena ' + zl(r.price) + (rc.off ? ' z rabatem −' + rc.off + '%' : '') + ' minus wpłacony zadatek ' + zl(rc.minus) + ' = ' + zl(amount) + '. Na paragonie różnica do ceny pokaże się jako rabat.' : 'Wybierz rytuał. Od ceny odejmij zadatek ' + zl(rc.minus) + '.')
      : vou ? 'Na paragonie: „Voucher kwotowy' + (amount ? ' ' + zl(amount) : '') + '”. Voucher PDF pójdzie na e-mail klientki. Najwyżej ' + zl(r.max) + '.'
      : dep ? 'Na paragonie: „' + r.name + '”. Przy rytuale wystawiasz paragon już tylko na resztę kwoty.'
      : r && amount && amount < r.price ? `Na paragonie: ${r.name} ${zl(r.price)} i rabat ${zl(r.price - amount)}.` : '−15% za 5. rytuał, −20% w urodziny, −30% za 10. rytuał.';
    const box = $('#rcPayInfo');
    if (box) {
      box.hidden = rc.payment !== 'blik_telefon';
      box.innerHTML = rc.payment !== 'blik_telefon' ? '' : `
        <div class="row" style="align-items:center"><span class="small">Numer</span><span class="strong gold" style="font-size:20px;letter-spacing:.04em">${esc(BLIK_PHONE)}</span></div>
        <div class="row" style="align-items:center"><span class="small">Kwota</span><span class="strong">${amount ? zl(amount) : '—'}</span></div>
        <label class="check"><input type="checkbox" id="rcTransfer" ${rc.transferOk ? 'checked' : ''}> <span>Przelew dotarł na moje konto</span></label>`;
      const cb = $('#rcTransfer'); if (cb) cb.addEventListener('change', (e) => { rc.transferOk = e.target.checked; });
    }
  }

  // Podpowiedzi z kart lojalnościowych przy wpisywaniu nazwiska (uzupełniają e-mail i telefon).
  function bindRcHints() {
    let timer;
    $('#rcName').addEventListener('input', (e) => {
      clearTimeout(timer);
      const q = e.target.value.trim();
      timer = setTimeout(async () => {
        const box = $('#rcHints');
        if (!box) return;
        if (q.length < 3) { box.innerHTML = ''; return; }
        let list = [];
        try { list = (await Api.listCards(q)).slice(0, 4); } catch (ex) { /* bez podpowiedzi */ }
        if (!box.isConnected || $('#rcName').value.trim() !== q) return;
        box.innerHTML = list.length ? '<div class="panel panel--tight" style="background:var(--bg)">' + list.map((c) => `
          <div class="client"><button class="client__main" data-rchint="${esc(c.id)}">
            <span class="avatar">${esc(UI.initials(c.name))}</span>
            <span><span class="client__name">${esc(c.name)}</span><span class="client__meta">${esc(c.email || 'bez e-maila')}${c.phone ? ' · ' + esc(c.phone) : ''}</span></span>
          </button></div>`).join('') + '</div>' : '';
        box.querySelectorAll('[data-rchint]').forEach((b) => b.addEventListener('click', () => {
          const c = list.find((x) => x.id === b.dataset.rchint);
          rc.name = c.name; rc.email = c.email || rc.email; rc.phone = c.phone || rc.phone;
          $('#rcName').value = rc.name; $('#rcEmail').value = rc.email; $('#rcPhone').value = rc.phone;
          box.innerHTML = '';
        }));
      }, 250);
    });
  }

  async function issueRc() {
    const r = rcRitual();
    const err = $('#rcErr');
    err.hidden = true;
    const amount = toAmount(rc.amount);
    const name = rc.name.trim(), email = rc.email.trim().toLowerCase(), phone = rc.phone.trim();
    const problem = !r ? 'Wybierz rytuał, zadatek lub voucher.' : !(amount >= 1) ? (r.voucher ? 'Wpisz kwotę vouchera.' : r.deposit ? 'Wpisz kwotę zadatku.' : 'Wpisz kwotę.')
      : rcFree(r) && r.max && amount > r.max ? (r.voucher ? 'Voucher' : 'Zadatek') + ' może mieć najwyżej ' + zl(r.max) + '.'
      : !rcFree(r) && amount > r.price ? 'Kwota nie może być wyższa niż cena rytuału (' + zl(r.price) + ').'
      : !rc.payment ? 'Wybierz sposób płatności.' : rc.payment === 'blik_telefon' && !rc.transferOk ? 'Zaznacz, że przelew BLIK dotarł na konto.'
      : name.length < 2 ? 'Wpisz imię i nazwisko.' : email && !EMAIL_RE.test(email) ? 'Sprawdź e-mail albo zostaw to pole puste.' : '';
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    const payLabel = RC_PAY.find((x) => x[0] === rc.payment)[1].toLowerCase();
    if (!(await UI.ask(`Wystawić paragon fiskalny na ${zl(amount)}? ${r.voucher ? 'Voucher kwotowy ' + zl(amount) : r.deposit ? 'Zadatek na poczet rezerwacji terminu' : r.name + (rc.minus ? ' (po odliczeniu zadatku ' + zl(rc.minus) + ')' : '')}, płatność: ${payLabel}. ${email ? (r.voucher ? 'Voucher PDF i e-paragon' : 'E-paragon') + ' pójdzie na ' + email + '.' : r.voucher ? 'Bez e-maila: paragon wydrukuje się na kasie, a voucher PDF trafi na adres sklepu.' : 'Bez e-maila: wydrukuje się tylko paragon na kasie.'}`, 'Wystaw paragon'))) return;
    const btn = $('#rcIssue');
    btn.disabled = true;
    btn.textContent = 'Wysyłam do sklepu…';
    try {
      const res = await Api.issueReceipt({
        client_ref: rc.ref || (rc.ref = crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
        product_id: r.id, amount, payment: rc.payment, name, email: email || undefined, phone: phone || undefined
      });
      showRcResult(res);
      if (rcPre && rcPre.alertId && rc.minus && !rcFree(r)) {
        Api.riskAlertDepositSettle(rcPre.alertId).then(() => { loadPlan(); loadRisks(); }).catch(() => {});
        rcPre = null;
      }
      rc = newRc();
      rcVType = null; markVType(); { const vb = $('#rcVouchers'); if (vb) vb.innerHTML = ''; }
      sheetIn.querySelectorAll('#rcAmount, #rcName, #rcEmail, #rcPhone').forEach((x) => { x.value = ''; });
      $('#rcRest').hidden = true;
      updateRc();
      sheet.scrollTop = 0;
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
    btn.disabled = false;
    btn.textContent = 'Wystaw paragon';
  }

  function showRcResult(r) {
    const box = $('#rcResult');
    if (!box) return;
    box.innerHTML = `<section class="panel panel--gold" style="gap:10px">
      <span class="eyebrow eyebrow--gold">${r.duplicate ? 'Ten paragon był już wysłany' : 'Paragon wystawiony'} · ${esc(r.service)}</span>
      <span class="strong" style="font-size:17px">Zamówienie nr ${esc(r.order_number)} · ${zl(r.total)}</span>
      <span class="small">${r.email ? 'E-paragon pójdzie na ' + esc(r.email) + ', gdy drukarka potwierdzi paragon.' : 'Bez e-maila klientki: paragon wydrukuje się na kasie.'}</span>
      <div class="hint" id="rcStatus" role="status">Paragon w kolejce…</div>
      <button class="btn btn--ghost btn--sm" id="rcCheck" hidden>Sprawdź ponownie</button>
    </section>`;
    $('#rcCheck').addEventListener('click', () => pollRc(r.order_id));
    pollRc(r.order_id);
  }

  // Status co 3 s, najdłużej 60 s (jak przy voucherach).
  async function pollRc(orderId) {
    const run = ++rcPoll;
    const started = Date.now();
    const again = $('#rcCheck'); if (again) again.hidden = true;
    const set = (text, kind) => { const el = $('#rcStatus'); if (el) { el.textContent = text; el.className = 'hint' + (kind ? ' hint--' + kind : ''); } };
    while (run === rcPoll && $('#rcStatus')) {
      let s = null;
      try { s = await Api.ritualReceiptStatus(orderId); } catch (e) { /* spróbuję jeszcze raz */ }
      if (run !== rcPoll) return;
      if (s && s.receipt === 'confirmed') { set('Paragon wydrukowany ✅ E-paragon wysłany.', 'reward'); loadRcHistory(); return; }
      if (s && s.receipt === 'error') { set('Błąd paragonu' + (s.error ? ': ' + s.error : '') + '. Sprawdź program eDPS i zamówienie w WooCommerce.', 'error'); loadRcHistory(); break; }
      if (Date.now() - started >= 60000) { set('Paragon czeka – sprawdź, czy komputer z eDPS jest włączony.', 'error'); loadRcHistory(); break; }
      set(s && s.receipt === 'sent' ? 'Paragon wysłany do drukarki…' : 'Paragon w kolejce…');
      await new Promise((res) => setTimeout(res, 3000));
    }
    const b = $('#rcCheck'); if (b && run === rcPoll) b.hidden = false;
  }

  async function loadRcHistory() {
    const box = $('#rcHistory');
    if (!box) return;
    let list;
    try { list = await Api.ritualReceipts(); } catch (e) { box.innerHTML = '<p class="error" style="padding:12px 0">' + esc(e.message) + '</p>'; return; }
    if (!box.isConnected) return;
    if (!list.length) { box.innerHTML = '<p class="small" style="padding:12px 0;margin:0">Nie ma jeszcze paragonów za rytuały i zadatki z panelu.</p>'; return; }
    box.innerHTML = list.map((s) => {
      const d = new Date(s.created_at);
      const when = UI.fmtShort(s.created_at) + ', ' + d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
      const ok = s.receipt === 'confirmed', bad = s.receipt === 'error';
      return `<div class="list-row" style="flex-direction:column;gap:4px">
        <div class="row" style="align-items:baseline"><span>${esc(s.service)}</span><span class="strong" style="color:var(--text)">${zl(s.total)}</span></div>
        <div class="row" style="align-items:center"><span class="small">${esc(when)} · ${esc(s.name || '')}${s.order_number ? ' · nr ' + esc(s.order_number) : ''}</span>
          <span class="small ${ok ? 'gold' : bad ? 'error' : ''}">${esc(RECEIPT[s.receipt] || s.receipt)}</span></div>
        ${s.error ? `<span class="error" style="font-size:12.5px">${esc(s.error)}</span>` : ''}
      </div>`;
    }).join('');
  }

  // ---------- promocje (zakładka „Promocje” w aplikacji klientki) ----------
  function renderPromos() {
    main.innerHTML = `
      ${tabsHtml()}
      <h1>Promocje</h1>
      <form class="panel" id="promoForm" style="gap:12px" novalidate>
        <span class="eyebrow eyebrow--gold">Nowa promocja</span>
        <div class="field"><label for="pTitle">Nazwa</label><input class="input" id="pTitle" maxlength="80" placeholder="np. Head SPA Premium −20% w listopadzie" autocomplete="off"></div>
        <div class="field"><label for="pBody">Opis (nieobowiązkowy)</label><textarea class="input" id="pBody" rows="3" maxlength="600" placeholder="Co obejmuje, dla kogo, jak skorzystać"></textarea></div>
        <div class="field"><label for="pUntil">Ważna do (włącznie, puste = bez końca)</label><input class="input" id="pUntil" type="date" min="${Rules.dayPL(0)}"></div>
        <label class="check"><input type="checkbox" id="pNotify" checked> <span>Wyślij powiadomienie klientkom, które mają aplikację z powiadomieniami i zgodę na oferty</span></label>
        <button class="btn btn--gold" type="submit" id="pSave">Opublikuj promocję</button>
      </form>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">Promocje w aplikacji</span>
        <div id="promoList"><div class="spinner"></div></div>
        <p class="small" style="margin:0">Klientki widzą promocje w zakładce „Promocje” na dole aplikacji. Po dacie „ważna do” promocja sama znika.</p>
      </section>`;
    bindTabs();
    $('#promoForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = $('#pTitle').value.trim(), notify = $('#pNotify').checked;
      if (title.length < 2) { toast('Wpisz nazwę promocji.', 'error'); $('#pTitle').focus(); return; }
      if (notify && !(await UI.ask('Opublikować promocję „' + title + '” i wysłać powiadomienie klientkom? Powiadomienia nie da się cofnąć.', 'Opublikuj'))) return;
      const btn = $('#pSave'); btn.disabled = true;
      try {
        const r = await Api.promotionAdd({ title, body: $('#pBody').value, until: $('#pUntil').value || null, notify });
        toast(r && r.pushed != null ? 'Promocja opublikowana. Powiadomienie: ' + r.pushed + ' ' + UI.plural(r.pushed, 'klientka', 'klientki', 'klientek') + '.' : 'Promocja opublikowana.', 'reward');
        renderPromos();
      } catch (err) { fail(err); btn.disabled = false; }
    });
    loadPromos();
  }
  async function loadPromos() {
    const box = $('#promoList');
    let list;
    try { list = await Api.promotionsList(); } catch (e) { box.innerHTML = `<p class="small">${esc(e.message)}</p>`; return; }
    if (!box.isConnected) return;
    const until = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
    box.innerHTML = list.length ? `<div class="panel panel--tight">${list.map((p) => `<div class="list-row" style="align-items:flex-start;gap:12px">
        <div style="display:flex;flex-direction:column;gap:4px;min-width:0">
          <div class="strong">${esc(p.title)}${p.ended ? ' <span class="tag">zakończona</span>' : ''}</div>
          ${p.body ? `<div class="small" style="white-space:pre-line">${esc(p.body)}</div>` : ''}
          <div class="small">${p.valid_until ? 'Ważna do ' + esc(until(p.valid_until)) : 'Bez daty końca'}${p.pushed != null ? ' · powiadomienie: ' + p.pushed : ''}</div>
        </div>
        <button class="btn btn--ghost btn--sm" data-promo-del="${p.id}" style="flex:0 0 auto;width:auto">${p.ended ? 'Usuń' : 'Zakończ'}</button>
      </div>`).join('')}</div>` : '<p class="small">Nie ma jeszcze żadnej promocji. Klientki widzą wtedy napis, że wkrótce coś się pojawi.</p>';
    box.querySelectorAll('[data-promo-del]').forEach((b) => b.addEventListener('click', async () => {
      const p = list.find((x) => String(x.id) === b.dataset.promoDel);
      if (!(await UI.ask((p.ended ? 'Usunąć' : 'Zakończyć teraz') + ' promocję „' + p.title + '”? Zniknie z aplikacji klientek.', p.ended ? 'Usuń' : 'Zakończ'))) return;
      try { await Api.promotionRemove(p.id); toast('Promocja usunięta z aplikacji.'); loadPromos(); } catch (e) { fail(e); }
    }));
  }

  async function renderSale() {
    main.innerHTML = `
      ${tabsHtml()}
      <h1>Sprzedaż vouchera</h1>
      <div id="saleResult"></div>
      <section style="display:flex;flex-direction:column;gap:10px">
        <div class="row"><span class="eyebrow">1 · Voucher</span><button class="linkbtn" id="vReload" style="min-height:0;padding:0">Odśwież ceny</button></div>
        <div id="vList"><div class="spinner"></div></div>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">2 · Ilość</span>
        <div class="stepper">
          <button type="button" id="qMinus" aria-label="Mniej">−</button>
          <output id="qVal" aria-live="polite">1</output>
          <button type="button" id="qPlus" aria-label="Więcej">+</button>
        </div>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">3 · Płatność</span>
        <div class="pay" role="radiogroup" aria-label="Sposób płatności">
          ${PAY.map(([k, l]) => `<button type="button" role="radio" data-pay="${k}" aria-checked="false">${l}</button>`).join('')}
        </div>
        <div class="panel panel--tight" id="payInfo" hidden></div>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <span class="eyebrow">4 · Dane do zamówienia</span>
        <div class="panel" style="gap:12px">
          <div id="cardPick"></div>
          <div class="field"><label for="sName">Imię i nazwisko</label><input class="input" id="sName" autocomplete="off"></div>
          <div class="field"><label for="sEmail">E-mail (na niego przyjdzie voucher PDF i e-paragon)</label><input class="input" id="sEmail" type="email" inputmode="email" autocomplete="off"></div>
          <div class="field"><label for="sPhone">Telefon</label><input class="input" id="sPhone" type="tel" autocomplete="off"></div>
          <p class="small" style="margin:0">Wszystkie pola są opcjonalne. Bez e-maila voucher PDF nie przyjdzie pocztą.</p>
        </div>
      </section>
      <section class="panel panel--gold" style="gap:12px">
        <div class="row"><span class="eyebrow eyebrow--gold">Do zapłaty</span><span class="strong gold" id="sTotal" style="font-size:22px">—</span></div>
        <div class="small" id="sStampInfo" hidden></div>
        <p class="error" id="sErr" role="alert" hidden></p>
        <button class="btn btn--gold" id="sellBtn" style="min-height:58px">Sprzedaj i wystaw paragon</button>
      </section>
      <section style="display:flex;flex-direction:column;gap:10px">
        <div class="row"><span class="eyebrow">Ostatnie sprzedaże</span><button class="linkbtn" id="hReload" style="min-height:0;padding:0">Odśwież</button></div>
        <div class="panel panel--tight" id="sHistory"><div class="spinner"></div></div>
      </section>`;
    bindTabs();
    $('#vReload').addEventListener('click', () => { vouchers = null; loadVouchers(); });
    $('#hReload').addEventListener('click', () => loadHistory());
    $('#qMinus').addEventListener('click', () => { sale.qty = Math.max(1, sale.qty - 1); updateSale(); });
    $('#qPlus').addEventListener('click', () => { sale.qty = Math.min(10, sale.qty + 1); updateSale(); });
    main.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => { if (sale.payment !== b.dataset.pay) sale.transferOk = false; sale.payment = b.dataset.pay; updateSale(); }));
    [['#sName', 'name'], ['#sEmail', 'email'], ['#sPhone', 'phone']].forEach(([sel, key]) => {
      const el = $(sel);
      el.value = sale[key];
      el.addEventListener('input', () => { sale[key] = el.value; });
    });
    $('#sellBtn').addEventListener('click', sell);
    renderCardPick();
    updateSale();
    loadVouchers();
    loadHistory();
    const p = pending.get();
    if (p && !$('#saleResult').innerHTML) showResult(p, p.product_name);
  }

  async function loadVouchers() {
    const box = $('#vList');
    if (!box) return;
    if (!vouchers) {
      box.innerHTML = '<div class="spinner"></div>';
      try { vouchers = await Api.vouchersList(); } catch (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; return; }
    }
    if (!vouchers.length) { box.innerHTML = '<p class="small">Sklep nie zwrócił żadnych voucherów.</p>'; return; }
    if (sale.productId && !vouchers.some((v) => v.id === sale.productId)) sale.productId = null;
    box.innerHTML = '<div class="picks" role="radiogroup" aria-label="Voucher">' + groupedPicks(vouchers, (v) => `
      <button type="button" class="pick" role="radio" data-v="${v.id}" aria-checked="false">
        <span><span class="pick__name">${esc(v.name)}</span>${v.stamps ? `<span class="pick__meta">pakiet · ${stampWord(v.stamps)} na karcie</span>` : ''}</span>
        <span class="pick__price">${zl(v.price)}</span>
      </button>`) + '</div>';
    box.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { sale.productId = +b.dataset.v; updateSale(); }));
    updateSale();
  }

  function selected() { return (vouchers || []).find((v) => v.id === sale.productId) || null; }

  function updateSale() {
    const v = selected();
    main.querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.v === sale.productId)));
    main.querySelectorAll('[data-pay]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.pay === sale.payment)));
    const q = $('#qVal'); if (q) q.textContent = sale.qty;
    renderPayInfo(v);
    const sb = $('#sellBtn');
    if (sb && !sb.disabled) sb.textContent = sale.payment === 'blik' ? 'Utwórz płatność BLIK' : 'Sprzedaj i wystaw paragon';
    const t = $('#sTotal'); if (t) t.textContent = v ? zl(v.price * sale.qty) : '—';
    const info = $('#sStampInfo');
    if (info) {
      const n = v ? v.stamps * sale.qty : 0;
      info.hidden = !v;
      info.innerHTML = !v ? '' : !n ? 'Ten voucher nie daje pieczątki przy zakupie. Pieczątka przysługuje przy wizycie.'
        : sale.card ? `${sale.payment === 'blik' ? 'Po opłaceniu' : 'Po sprzedaży'} na kartę ${esc(sale.card.name)} trafi <b class="gold">+${stampWord(n)}</b> (zakup pakietu).`
          : `Pakiet daje ${stampWord(n)}. Wybierz kartę lojalnościową, żeby dodały się same.`;
    }
  }

  // Podpowiedź pod płatnością: dla BLIK-a na telefon numer, kwota i potwierdzenie przelewu.
  function renderPayInfo(v) {
    const box = $('#payInfo');
    if (!box) return;
    const total = v ? zl(v.price * sale.qty) : '—';
    if (sale.payment === 'blik_telefon') {
      box.hidden = false;
      box.innerHTML = `
        <span class="small">Klientka robi przelew BLIK na telefon:</span>
        <div class="row" style="align-items:center"><span class="small">Numer</span><span class="strong gold" style="font-size:20px;letter-spacing:.04em">${esc(BLIK_PHONE)}</span></div>
        <div class="row" style="align-items:center"><span class="small">Kwota</span><span class="strong">${total}</span></div>
        <div class="row" style="align-items:center"><span class="small">Tytuł</span><span class="small" style="text-align:right">${v ? 'Voucher ' + esc(v.name) : 'wybierz voucher'}</span></div>
        <label class="check"><input type="checkbox" id="transferOk" ${sale.transferOk ? 'checked' : ''}> <span>Przelew dotarł na moje konto</span></label>`;
      $('#transferOk').addEventListener('change', (e) => { sale.transferOk = e.target.checked; });
    } else if (sale.payment === 'blik') {
      box.hidden = false;
      box.innerHTML = '<span class="small">Po kliknięciu otworzy się okno PayU. Wpisujesz kod BLIK od klientki, a ona zatwierdza płatność w swojej aplikacji. Paragon wydrukuje się dopiero po opłaceniu.</span>';
    } else {
      box.hidden = true;
      box.innerHTML = '';
    }
  }

  function renderCardPick() {
    const box = $('#cardPick');
    if (!box) return;
    if (sale.card) {
      box.innerHTML = `<div class="row" style="align-items:center">
        <span><span class="eyebrow eyebrow--gold">Karta lojalnościowa</span><br><span class="strong">${esc(sale.card.name)}</span> <span class="small">· ${sale.card.stamps}/10 · karta ${esc(sale.card.code)}</span></span>
        <button class="linkbtn" id="cardUnpick" style="min-height:0;padding:0">Odłącz</button></div>`;
      $('#cardUnpick').addEventListener('click', () => { sale.card = null; renderCardPick(); updateSale(); });
      return;
    }
    box.innerHTML = `<div class="field"><label for="cSearch">Karta lojalnościowa (szukaj po telefonie, nazwisku lub e-mailu)</label>
      <input class="input" id="cSearch" type="search" autocomplete="off" placeholder="np. 600 100 200 albo Kowalska"></div>
      <div id="cResults"></div>`;
    let timer;
    $('#cSearch').addEventListener('input', (e) => {
      clearTimeout(timer);
      const q = e.target.value.trim();
      timer = setTimeout(async () => {
        const res = $('#cResults');
        if (!res) return;
        if (q.length < 2) { res.innerHTML = ''; return; }
        let list;
        try { list = await Api.listCards(q); } catch (ex) { res.innerHTML = '<p class="error">' + esc(ex.message) + '</p>'; return; }
        res.innerHTML = list.length ? '<div class="panel panel--tight" style="background:var(--bg)">' + list.slice(0, 6).map((c) => `
          <div class="client"><button class="client__main" data-card="${esc(c.id)}">
            <span class="avatar">${esc(UI.initials(c.name))}</span>
            <span><span class="client__name">${esc(c.name)}</span><span class="client__meta">${esc(c.phone || 'bez telefonu')}${c.email ? ' · ' + esc(c.email) : ''} · ${c.stamps}/10</span></span>
          </button></div>`).join('') + '</div>' : '<p class="small" style="margin:0">Brak kart dla tego wyszukiwania.</p>';
        res.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () => {
          const c = list.find((x) => x.id === b.dataset.card);
          // dane z poprzednio wybranej karty nie mogą zostać przy nowej
          const prev = sale.filled || {};
          sale.card = c;
          sale.name = c.name;
          sale.phone = c.phone || (sale.phone === prev.phone ? '' : sale.phone);
          sale.email = c.email || (sale.email === prev.email ? '' : sale.email);
          sale.filled = { phone: c.phone || '', email: c.email || '' };
          $('#sName').value = sale.name;
          $('#sPhone').value = sale.phone;
          $('#sEmail').value = sale.email;
          renderCardPick();
          updateSale();
        }));
      }, 250);
    });
  }

  async function sell() {
    const v = selected();
    const err = $('#sErr');
    err.hidden = true;
    const problem = !v ? 'Wybierz voucher.' : !sale.payment ? 'Wybierz sposób płatności.'
      : sale.payment === 'blik_telefon' && !sale.transferOk ? 'Zaznacz, że przelew BLIK dotarł na konto.'
      : sale.email.trim() && !EMAIL_RE.test(sale.email.trim()) ? 'Sprawdź adres e-mail.' : '';
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    const total = v.price * sale.qty;
    const q = sale.payment === 'blik'
      ? [`Utworzyć płatność BLIK na ${zl(total)}? ${v.name} × ${sale.qty}. Paragon wydrukuje się po opłaceniu.`, 'Utwórz płatność']
      : [`Wystawić paragon fiskalny na ${zl(total)}? ${v.name} × ${sale.qty}, płatność: ${PAY_LABEL[sale.payment]}.`, 'Wystaw paragon'];
    if (!(await UI.ask(q[0], q[1]))) return;
    // Okno płatności otwieramy od razu po kliknięciu (inaczej przeglądarka je zablokuje),
    // a adres PayU wstawiamy, gdy sklep utworzy zamówienie.
    const payWin = sale.payment === 'blik' ? window.open('', '_blank') : null;
    if (payWin) payWin.document.write('<meta name="viewport" content="width=device-width"><p style="font:18px sans-serif;padding:24px">Otwieram płatność BLIK…</p>');
    const btn = $('#sellBtn');
    btn.disabled = true;
    btn.textContent = 'Wysyłam do sklepu…';
    try {
      const r = await Api.sellVoucher({
        client_ref: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
        product_id: v.id, qty: sale.qty, payment: sale.payment,
        name: sale.name.trim() || undefined, email: sale.email.trim() || undefined, phone: sale.phone.trim() || undefined,
        card_id: sale.card ? sale.card.id : undefined
      });
      if (r.duplicate) throw new Error('Ta sprzedaż została już wysłana. Sprawdź listę ostatnich sprzedaży.');
      if (payWin) { if (r.pay_url) payWin.location.href = r.pay_url; else payWin.close(); }
      if (r.card && r.stamps_added) Api.notifyStamp(r.card.id, r.card.stamps).catch(() => {});
      rememberEmail(sale.card, sale.email.trim().toLowerCase());
      sale = newSale();
      renderSale();
      showResult(r, v.name);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      if (payWin) payWin.close();
      btn.disabled = false;
      btn.textContent = sale.payment === 'blik' ? 'Utwórz płatność BLIK' : 'Sprzedaj i wystaw paragon';
      err.textContent = e.message;
      err.hidden = false;
    }
  }

  // E-mail wpisany przy sprzedaży zapisuje się na karcie, żeby następnym razem wstawił się sam.
  async function rememberEmail(card, email) {
    if (!card || !email || card.email === email) return;
    try {
      const c = await Api.getCard(card.id);
      if (c) await Api.updateCard(c.id, { name: c.name, phone: c.phone, day: c.bday_day, month: c.bday_month, note: c.note, email });
    } catch (e) { /* sprzedaż się udała, e-mail można dopisać ręcznie */ }
  }

  function showResult(r, productName) {
    const box = $('#saleResult');
    if (!box) return;
    const waiting = r.paid === false;
    if (waiting) pending.set({ order_id: r.order_id, order_number: r.order_number, total: r.total, paid: false, pay_url: r.pay_url, stamps_expected: r.stamps_expected, product_name: productName });
    box.innerHTML = `<section class="panel panel--gold" style="gap:10px">
      <span class="eyebrow eyebrow--gold">${waiting ? 'Płatność BLIK' : 'Sprzedano'} · ${esc(productName)}</span>
      <span class="strong" style="font-size:17px">Zamówienie nr ${esc(r.order_number)} · ${zl(r.total)}</span>
      ${waiting ? `<div id="rPay" style="display:flex;flex-direction:column;gap:8px">
        <span class="small">Okno PayU otworzyło się w nowej karcie. Wpisz tam kod BLIK, który poda Ci klientka, a klientka zatwierdzi płatność w aplikacji swojego banku. Potem wróć tutaj, paragon wydrukuje się sam.</span>
        <a class="btn btn--gold" href="${esc(r.pay_url)}" target="_blank" rel="noopener">Otwórz płatność BLIK ponownie</a>
      </div>` : ''}
      <div class="hint" id="rStatus" role="status">${waiting ? 'Czekam na płatność BLIK…' : 'Paragon w kolejce…'}</div>
      <div id="rStamps">${stampsHtml(r)}</div>
      <button class="btn btn--ghost btn--sm" id="rCheck" hidden>Sprawdź ponownie</button>
    </section>`;
    $('#rCheck').addEventListener('click', () => pollReceipt(r.order_id, waiting));
    pollReceipt(r.order_id, waiting);
  }

  function stampsHtml(r) {
    const ok = r.stamps_added ? `<span class="small gold">Dodano ${stampWord(r.stamps_added)} na kartę (zakup pakietu).</span>` : '';
    const bad = r.stamp_error ? `<span class="error" style="font-size:13px">Pieczątki: ${esc(r.stamp_error)} Dodano ${r.stamps_added} z ${r.stamps_expected}.</span>` : '';
    const later = r.paid === false && r.stamps_expected ? `<span class="small">Po opłaceniu na kartę trafi +${stampWord(r.stamps_expected)}.</span>` : '';
    return ok + bad + later;
  }

  // Odpytuje status co 3 s. Paragon czekamy najdłużej 60 s, płatność BLIK do 5 minut.
  async function pollReceipt(orderId, waitPay) {
    const run = ++pollRun;
    let started = Date.now();
    let paying = !!waitPay;
    const again = $('#rCheck');
    if (again) again.hidden = true;
    const set = (text, kind) => { const el = $('#rStatus'); if (el) { el.textContent = text; el.className = 'hint' + (kind ? ' hint--' + kind : ''); } };
    set(paying ? 'Czekam na płatność BLIK…' : 'Paragon w kolejce…');
    while (run === pollRun && tab === 'sale') {
      let s = null;
      try { s = await Api.receiptStatus(orderId); } catch (e) { /* spróbujemy jeszcze raz */ }
      if (run !== pollRun) return;
      if (s && s.stamps_added !== undefined) { const st = $('#rStamps'); if (st) st.innerHTML = stampsHtml(s); if (s.card && s.stamps_added) Api.notifyStamp(s.card.id, s.card.stamps).catch(() => {}); }
      if (s && s.failed) { pending.clear(); set('Płatność nieudana lub anulowana. Paragonu nie ma.', 'error'); const p = $('#rPay'); if (p) p.hidden = true; loadHistory(); return; }
      if (s && s.paid === false) {
        if (Date.now() - started >= 300000) { set('Płatność BLIK jeszcze nie dotarła. Sprawdź ponownie za chwilę.', 'error'); loadHistory(); break; }
        set('Czekam na płatność BLIK…');
      } else {
        if (paying) { paying = false; started = Date.now(); pending.clear(); const p = $('#rPay'); if (p) p.hidden = true; }
        if (s && s.receipt === 'confirmed') { set('Paragon wydrukowany ✅', 'reward'); loadHistory(); return; }
        if (s && s.receipt === 'error') { set('Błąd paragonu. Sprawdź program eDPS i zamówienie w WooCommerce.', 'error'); loadHistory(); break; }
        if (Date.now() - started >= 60000) { set('Paragon czeka – sprawdź, czy komputer z eDPS jest włączony.', 'error'); loadHistory(); break; }
        set(s && s.receipt === 'sent' ? 'Paragon wysłany do drukarki…' : 'Opłacone. Paragon w kolejce…');
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    const b = $('#rCheck');
    if (b && run === pollRun) b.hidden = false;
  }

  // Po wczytaniu historii dociąga ze sklepu aktualny status sprzedaży z ostatnich 7 dni,
  // które nie mają jeszcze wydrukowanego paragonu (np. stary, fałszywy błąd).
  async function loadHistory(refreshed) {
    const box = $('#sHistory');
    if (!box) return;
    let list;
    try { list = await Api.voucherSales(); } catch (e) { box.innerHTML = '<p class="error" style="padding:12px 0">' + esc(e.message) + '</p>'; return; }
    if (!list.length) { box.innerHTML = '<p class="small" style="padding:12px 0;margin:0">Nie ma jeszcze sprzedaży z panelu.</p>'; return; }
    box.innerHTML = list.map((s) => {
      const d = new Date(s.created_at);
      const when = UI.fmtShort(s.created_at) + ', ' + d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
      const ok = s.receipt === 'confirmed';
      const bad = s.receipt === 'error' || s.receipt === 'failed';
      return `<div class="list-row" style="flex-direction:column;gap:4px">
        <div class="row" style="align-items:baseline"><span>${esc(s.product_name)}${s.qty > 1 ? ' × ' + s.qty : ''}</span><span class="strong" style="color:var(--text)">${zl(s.total)}</span></div>
        <div class="row" style="align-items:center"><span class="small">${esc(when)}${s.order_number ? ' · nr ' + esc(s.order_number) : ''}${s.stamps_added > 0 ? ' · +' + s.stamps_added + ' piecz.' : ''}</span>
          <span class="small ${ok ? 'gold' : bad ? 'error' : ''}" style="${bad ? 'font-size:13px' : ''}">${esc(s.receipt === 'pending' && s.order_id ? RECEIPT.waiting_payment : RECEIPT[s.receipt] || s.receipt)}${!ok && s.receipt !== 'failed' && s.order_id ? ` <button class="linkbtn" data-check="${s.order_id}" style="min-height:0;padding:0;font-size:13px">sprawdź</button>` : ''}</span></div>
        ${s.error ? `<span class="error" style="font-size:12.5px">${esc(s.error)}</span>` : ''}
      </div>`;
    }).join('');
    box.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { const r = await Api.receiptStatus(+b.dataset.check); toast('Zamówienie ' + (r.order_number || b.dataset.check) + ': ' + (r.failed ? 'płatność nieudana' : r.paid === false ? RECEIPT.waiting_payment : RECEIPT[r.receipt] || r.receipt) + '.'); } catch (e) { fail(e); }
      loadHistory();
    }));
    if (refreshed) return;
    const weekAgo = Date.now() - 7 * 864e5;
    const stale = list.filter((s) => s.order_id && !['confirmed', 'failed'].includes(s.receipt) && new Date(s.created_at) > weekAgo);
    if (!stale.length) return;
    for (const s of stale) { try { await Api.receiptStatus(s.order_id); } catch (e) { /* zostaje stary status */ } }
    loadHistory(true);
  }

  start();
})();
