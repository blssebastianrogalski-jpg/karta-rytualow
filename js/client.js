// Aplikacja klientki: karta, urodziny, promocje.
(function () {
  const CFG = window.APP_CONFIG;
  const { esc, $, toast } = UI;
  const main = $('#main');
  const nav = $('#nav');
  let card = null;
  let requests = [];       // prośby o termin (dla klientek bez Booksy)
  let reqDay = null;       // dzień podpowiedziany w formularzu (np. dzień urodzin)
  let retryOf = null;      // „inny dzień” po propozycji wolnych godzin
  let moveOf = null;       // przełożenie umówionej wizyty (id z planu dnia; także wizyty z Booksy i Wolnego Okienka)
  let gaps = [];           // wolne terminy po odwołaniu albo z grafiku (kto pierwszy, ten lepszy)
  let gapPick = null;      // wybrana godzina z wolnego terminu: { id, at, max }
  let screen = 'card';
  let allVisits = null;    // cała historia wizyt (zakładki „Moje rytuały” i „Pakiet”)
  let allPlanned = null;   // wszystkie umówione wizyty (pakiet z Booksy widzi też te daleko do przodu)
  let pushOn = null;       // czy ten telefon ma zapisaną subskrypcję powiadomień (null = nie wiem)
  let poll = null;
  let installEvt = null;
  // Karta działa tylko jako aplikacja z ikony na ekranie telefonu. W przeglądarce pokazujemy instrukcję instalacji.
  const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const UA = navigator.userAgent;
  const IOS = /iphone|ipad|ipod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  const IN_APP = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Messenger|Line\/|; wv\)/i.test(UA);
  // Pomiar instalacji: tylko typ telefonu (android / iphone / inny), bez modelu i innych danych.
  const PLATFORM = IOS ? 'iphone' : /android/i.test(UA) ? 'android' : 'inny';
  const NEW_WORDS = !!CFG.INSTALL_NEW_WORDS_FROM && Rules.dayPL(0) >= CFG.INSTALL_NEW_WORDS_FROM;
  function deviceId() {
    try {
      let d = localStorage.getItem('tctd.dev');
      if (!d) { d = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('tctd.dev', d); }
      return d;
    } catch (e) { return null; }
  }
  function logInstall(event) {
    const dev = deviceId();
    if (!dev || Api.demo || !Api.logInstallEvent) return;
    Api.logInstallEvent({ device: dev, platform: PLATFORM, inApp: IN_APP, event, words: NEW_WORDS ? 'nowa' : 'stara', token: CardStore.get() }).catch(() => { /* pomiar nie może przeszkadzać karcie */ });
  }
  let installLogged = false;

  if (Api.demo) $('#demoBar').hidden = false;
  UI.registerSW();

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (screen === 'install') renderInstall(); else if (screen === 'card' && card) render(); });
  window.addEventListener('appinstalled', () => { installEvt = null; if (screen === 'install') renderInstall(true); });

  const CONSENT_TEXT = 'Chcę dostawać powiadomienia w aplikacji i SMS: przypomnienia o wizycie, prezencie urodzinowym i ofertach specjalnych. Zgodę mogę wycofać w każdej chwili.';
  const CONSENT_ASK = 'Zgoda na powiadomienia i SMS nie jest zaznaczona. Bez niej nie mogę przypomnieć Ci o wizycie, ofertach specjalnych ani o prezencie urodzinowym −20%. Zaznaczyć zgodę?';
  const CONSENT_KEY = 'tctd.consentAsked';
  let myConsent = null;    // zgoda na SMS i oferty (null = jeszcze nie wiem)
  let myReview = null;     // opinia w Google: { done, clicked } (null = jeszcze nie wiem)
  const pushSupported = () => !!CFG.PUSH_PUBLIC_KEY && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  const VISIT_LABEL = {
    stamp: 'Pojedynczy rytuał',
    package_buy: 'Zakup pakietu',
    package_visit: 'Wizyta z pakietu',
    birthday: 'Rytuał urodzinowy −20%',
    referral: 'Pieczątka za polecenie',
    gap: 'Dodatkowa pieczątka za wolny termin',
    review: 'Pieczątka za opinię'
  };

  // kod polecającej z linku …/?p=KOD (czeka, aż koleżanka założy kartę)
  const REF_KEY = 'tctd.ref';
  const RefStore = {
    get() { try { return localStorage.getItem(REF_KEY); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(REF_KEY, v); } catch (e) { /* ignore */ } },
    clear() { try { localStorage.removeItem(REF_KEY); } catch (e) { /* ignore */ } }
  };
  let refName = null;
  async function loadRefName() {
    const code = RefStore.get();
    if (!code || refName !== null) return refName;
    try { const r = await Api.referralInfo(code); refName = r ? r.name : ''; } catch (e) { return null; }
    if (!refName) RefStore.clear();
    return refName;
  }

  // ---------- start ----------
  async function start() {
    const params = new URLSearchParams(location.search);
    let linkToken = params.get('k');
    const shortLink = params.get('c');
    const refCode = (params.get('p') || '').trim().toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(refCode)) RefStore.set(refCode);
    if (shortLink && !linkToken) {
      try { linkToken = await Api.cardByLink(shortLink); } catch (e) { /* bez połączenia: spróbuje zapisanej karty */ }
      if (!linkToken) {
        history.replaceState(null, '', location.pathname);
        if (!CardStore.get()) return renderJoin('Ten link do karty jest nieaktualny. Poproś w studiu o nowy albo zaloguj się kodem SMS.');
      }
    }
    if (!STANDALONE && !Api.demo) {
      if (linkToken) CardStore.set(linkToken);
      // iPhone trzyma aplikację z ekranu osobno od Safari, więc link karty musi trafić do ikony
      const keep = IOS && (linkToken || CardStore.get());
      const ref = IOS && !keep && RefStore.get();
      const query = keep ? '?k=' + encodeURIComponent(keep) : ref ? '?p=' + encodeURIComponent(ref) : '';
      history.replaceState(null, '', location.pathname + query);
      if (query) carryToIcon(query);
      return renderInstall();
    }
    if (linkToken || refCode) history.replaceState(null, '', location.pathname);
    if (linkToken) CardStore.set(linkToken);
    const token = CardStore.get();
    if (!token) return renderJoin();
    try {
      card = await Api.getMyCard(token);
    } catch (e) {
      main.innerHTML = '<div class="panel"><h2>Brak połączenia</h2><p class="lead">Sprawdź internet i spróbuj ponownie.</p><button class="btn btn--gold" onclick="location.reload()">Spróbuj ponownie</button></div>';
      return;
    }
    if (!card) {
      CardStore.clear();
      return renderJoin('Nie znalazłam tej karty. Załóż nową albo poproś w studiu o link do swojej karty.');
    }
    if (STANDALONE) Api.markAppOpen(token, PLATFORM).catch(() => { /* bez wpływu na kartę */ });
    // link polecający otwarty przed wejściem na kartę, która już istniała (np. założona z rezerwacji Booksy)
    const pendingRef = RefStore.get();
    if (pendingRef && !card.referred_by_name && Api.claimReferral) {
      const res = await Api.claimReferral(token, pendingRef).catch(() => undefined);
      if (res !== undefined) RefStore.clear();
      if (res === 'welcome') { try { card = (await Api.getMyCard(token)) || card; } catch (e) { /* zostaje bez odświeżenia */ } toast('Polecenie zapisane: Twój pierwszy rytuał −10%.', 'reward'); }
    }
    // zgoda już jest, a subskrypcja mogła zniknąć (wylogowanie, ponowna instalacja), więc odnawiam ją po cichu
    if (pushSupported() && Notification.permission === 'granted') subscribePush(true).then(checkPush);
    else checkPush();
    if (linkToken) toast('Witaj, ' + firstName() + '! Twoja karta jest już w aplikacji.');
    await Promise.all([loadRequests(), loadGaps(), loadVisits()]);
    loadPromos();
    go(location.hash.replace('#', '') || 'card');
  }

  function firstName() { return card ? card.name.split(/\s+/)[0] : ''; }

  // ---------- instalacja (karta nie otwiera się w przeglądarce) ----------
  function carryToIcon(query) {
    const link = document.querySelector('link[rel="manifest"]');
    if (!link) return;
    const base = new URL('./', location.href).href;
    fetch(link.href).then((r) => r.json()).then((m) => {
      m.start_url = base + query + '#card';
      m.scope = base; m.id = base;
      m.icons = (m.icons || []).map((i) => ({ ...i, src: new URL(i.src, base).href }));
      link.href = 'data:application/manifest+json,' + encodeURIComponent(JSON.stringify(m));
    }).catch(() => { /* zostaje adres strony z linkiem karty */ });
  }

  function renderInstall(installed) {
    screen = 'install';
    nav.hidden = true;
    document.getElementById('app').classList.remove('app--nav');
    const hasCard = !!CardStore.get();
    const step = (n, html) => `<div class="install"><span class="install__n">${n}</span><span style="flex:1">${html}</span></div>`;
    let how;
    if (installed) {
      how = step('✓', 'Gotowe! Zamknij przeglądarkę i otwórz <b>Kartę rytuałów</b> z ikony na ekranie telefonu.');
    } else if (IN_APP) {
      how = step(1, 'Ten link otworzył się wewnątrz Messengera, Facebooka albo Instagrama. Stuknij <b>⋯</b> w rogu ekranu i wybierz <b>Otwórz w przeglądarce</b>' + (IOS ? ' (Safari)' : ' (Chrome)') + '.')
        + step(2, 'W przeglądarce zobaczysz tę stronę jeszcze raz, z instrukcją dodania karty do ekranu.');
    } else if (IOS) {
      how = step(1, NEW_WORDS ? 'Stuknij <b>Udostępnij</b> ⬆︎ na dole ekranu Safari (kwadrat ze strzałką w górę).' : 'Stuknij <b>Udostępnij</b> ⬆︎ na dole ekranu (w Safari).')
        + step(2, 'Przewiń w dół i wybierz <b>Do ekranu początkowego</b>, potem <b>Dodaj</b>.' + (NEW_WORDS ? ' To tylko skrót, tak jak zakładka w przeglądarce.' : ''))
        + step(3, 'Otwórz <b>Kartę rytuałów</b> z nowej ikony na ekranie telefonu.');
    } else if (installEvt) {
      how = `<button class="btn btn--gold" id="installBtn">${NEW_WORDS ? 'Dodaj kartę do ekranu' : 'Zainstaluj aplikację'}</button>`
        + step(2, 'Potem otwórz <b>Kartę rytuałów</b> z ikony na ekranie telefonu.');
    } else {
      how = step(1, 'Stuknij menu <b>⋮</b> w rogu przeglądarki.')
        + step(2, 'Wybierz <b>Zainstaluj aplikację</b> albo <b>Dodaj do ekranu głównego</b>. Jeśli widzisz <b>Otwórz w aplikacji</b>, karta jest już zainstalowana.')
        + step(3, 'Otwórz <b>Kartę rytuałów</b> z ikony na ekranie telefonu.');
    }
    main.innerHTML = `
      <div class="center" style="display:flex;flex-direction:column;align-items:center;gap:10px;padding-top:6px">
        <img src="img/mark.png" alt="" style="width:120px;height:120px">
        <span class="eyebrow eyebrow--gold">Karta rytuałów</span>
        <h1>${hasCard ? 'Twoja karta<br>czeka w aplikacji' : 'Dodaj kartę<br>do ekranu telefonu'}</h1>
        <p class="lead">${NEW_WORDS
          ? 'Karta to strona studia zapisana jako ikona na ekranie telefonu. Niczego nie pobierasz ze sklepu, prawie nie zajmuje miejsca i w każdej chwili możesz ją usunąć jak zwykłą ikonę.'
          : 'Karta rytuałów działa jako aplikacja na Twoim telefonie.'} Dzięki temu masz ją zawsze pod ręką i dostajesz przypomnienia o pieczątkach i urodzinach.</p>
      </div>
      <div class="chips"><span><strong>5. rytuał</strong> −15%</span><span><strong>10. rytuał</strong> −30%</span><span><strong>Urodziny</strong> −20%</span></div>
      ${!hasCard && RefStore.get() ? inviteBox('Dodaj kartę do ekranu telefonu i załóż ją w aplikacji. Rabat zapisze się na Twojej karcie.') : ''}
      <div class="panel" style="gap:10px">
        <span class="eyebrow eyebrow--gold">Jak dodać kartę</span>
        ${how}
      </div>
      ${NEW_WORDS && !installed ? '<div class="hint">Pytania? Pokażę Ci to przy najbliższej wizycie.</div>' : ''}
      ${hasCard && IOS ? '<p class="small center">Jeśli po otwarciu z ikony nie zobaczysz swojej karty, wybierz <b>Zaloguj kodem SMS</b> i wpisz numer zapisany w studiu. Pieczątki zostaną na swoim miejscu.</p>' : ''}`;
    fillInvite();
    if (!installLogged) { installLogged = true; logInstall('view'); }
    const ib = $('#installBtn');
    if (ib) ib.addEventListener('click', async () => {
      logInstall('prompt');
      installEvt.prompt();
      const r = await installEvt.userChoice.catch(() => null);
      if (r) logInstall(r.outcome === 'accepted' ? 'accepted' : 'dismissed');
      if (r && r.outcome === 'accepted') renderInstall(true);
    });
  }

  // ---------- zakładanie karty ----------
  // zaproszenie od koleżanki (imię dociąga się z bazy)
  function inviteBox(text) {
    return `<section class="panel panel--gold" style="gap:8px" id="invite"><span class="eyebrow eyebrow--gold" data-ref-name>Zaproszenie z polecenia</span><span class="strong" style="font-size:17px">Na pierwszy rytuał masz −10%</span><span class="small" style="color:var(--text-2)">${text}</span></section>`;
  }
  function fillInvite() {
    if (!$('#invite')) return;
    loadRefName().then((n) => {
      const box = $('#invite');
      if (!box) return;
      if (n === '') { box.remove(); const f = $('#jPhoneL'); if (f) f.textContent = 'Telefon (opcjonalnie)'; return; }
      if (n) box.querySelector('[data-ref-name]').textContent = 'Zaprasza Cię ' + n;
    });
  }

  function renderJoin(msg) {
    const invited = !!RefStore.get();
    nav.hidden = true;
    document.getElementById('app').classList.remove('app--nav');
    main.innerHTML = `
      <div class="center" style="display:flex;flex-direction:column;align-items:center;gap:10px;padding-top:6px">
        <img src="img/mark.png" alt="" style="width:120px;height:120px">
        <span class="eyebrow eyebrow--gold">Karta rytuałów</span>
        <h1>Każdy rytuał<br>coś Ci daje</h1>
        <p class="lead">Zbieraj pieczątki za wizyty w studiu. Przy 5. rytuale masz −15%, przy 10. aż −30%. A w dniu urodzin czeka na Ciebie −20%.</p>
      </div>
      <div class="chips"><span><strong>5. rytuał</strong> −15%</span><span><strong>10. rytuał</strong> −30%</span><span><strong>Urodziny</strong> −20%</span></div>
      ${msg ? '<p class="error" role="alert">' + esc(msg) + '</p>' : ''}
      ${invited ? inviteBox('Załóż kartę poniżej i podaj swój numer telefonu. Rabat −10% zapisze się na karcie i naliczę go przy płatności. Rabat z polecenia jest dla nowych klientek.') : ''}
      <div class="panel">
        <span class="eyebrow eyebrow--gold">Masz już kartę?</span>
        <p class="lead" style="font-size:14px;margin:0">Wpisz numer telefonu zapisany na karcie, a wyślę Ci SMS z kodem. Pieczątki zostaną na swoim miejscu.</p>
        <button class="btn btn--line" id="smsLoginBtn">Zaloguj kodem SMS</button>
      </div>
      <form class="panel" id="joinForm" novalidate>
        <h2>Załóż swoją kartę</h2>
        <div class="field"><label for="jName">Imię i nazwisko</label><input class="input" id="jName" autocomplete="name" required placeholder="np. Anna Kowalska"></div>
        <div class="field"><label for="jPhone" id="jPhoneL">${invited ? 'Telefon (do rabatu z polecenia)' : 'Telefon (opcjonalnie)'}</label><input class="input" id="jPhone" type="tel" autocomplete="tel" placeholder="np. 600 000 000"></div>
        <div class="field">
          <span class="label" id="jBdayL">Data urodzin (do rabatu −20%)</span>
          <div class="split" role="group" aria-labelledby="jBdayL">
            <select class="input" id="jDay" aria-label="Dzień urodzin">${UI.dayOptions()}</select>
            <select class="input" id="jMonth" aria-label="Miesiąc urodzin">${UI.monthOptions()}</select>
          </div>
          <span class="small">Bez roku. Datę zmienisz później tylko w studiu.</span>
        </div>
        <label class="check"><input type="checkbox" id="jOk"> <span>Zgadzam się, aby studio ${esc(CFG.STUDIO_NAME)} przechowywało moje imię, telefon i datę urodzin, wyłącznie do prowadzenia karty rytuałów.</span></label>
        <label class="check"><input type="checkbox" id="jMk"> <span>${CONSENT_TEXT}</span></label>
        <p class="error" id="jErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="jBtn">Załóż kartę</button>
      </form>
      <div class="panel">
        <span class="eyebrow">Masz już kartę w studiu?</span>
        <p class="lead" style="font-size:14px">Jeśli kartę założyła Ci Justyna w studiu, nie zakładaj nowej. Zaloguj się kodem SMS na numer zapisany w studiu albo otwórz link z SMS-a. Pieczątki przejdą same.</p>
      </div>`;
    fillInvite();
    $('#smsLoginBtn').addEventListener('click', () => renderSmsLogin());
    $('#joinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#jName').value.trim();
      const phone = $('#jPhone').value.trim();
      const day = +$('#jDay').value || null;
      const month = +$('#jMonth').value || null;
      const err = $('#jErr');
      const fail = (t) => { err.textContent = t; err.hidden = false; };
      if (name.length < 2) return fail('Wpisz imię i nazwisko.');
      if (!UI.validBday(day, month)) return fail('Sprawdź datę urodzin (dzień i miesiąc).');
      if (!$('#jOk').checked) return fail('Zaznacz zgodę, aby założyć kartę.');
      err.hidden = true;
      if (!$('#jMk').checked && await UI.ask(CONSENT_ASK, 'Tak, zaznacz zgodę', false, 'Dalej bez zgody')) $('#jMk').checked = true;
      const consent = $('#jMk').checked;
      // okno zgody telefonu pytam od razu po stuknięciu (iPhone pozwala tylko wtedy), kartę zapisuję w tym czasie
      const perm = consent && pushSupported() && Notification.permission === 'default' ? Notification.requestPermission().catch(() => 'default') : null;
      const btn = $('#jBtn'); btn.disabled = true; btn.textContent = 'Zakładam…';
      try {
        const ref = RefStore.get();
        if (ref && phone.replace(/\D/g, '').length < 9) throw new Error('Podaj numer telefonu, aby dostać rabat −10% z polecenia.');
        card = await Api.registerCard({ name, phone, day, month, ref });
        CardStore.set(card.token);
        RefStore.clear();
        if (STANDALONE) Api.markAppOpen(card.token, PLATFORM).catch(() => {});
        myConsent = await Api.setMyConsent(card.token, consent).catch(() => null);
        try { localStorage.setItem(CONSENT_KEY, '1'); } catch (e) { /* ignore */ }
        if (perm) perm.then((r) => r === 'granted' && subscribePush(true).then(() => { if (screen === 'card') render(); }));
        toast('Witaj, ' + firstName() + '! Twoja karta jest gotowa.');
        try { card = (await Api.getMyCard(card.token)) || card; } catch (e) { /* karta z rejestracji wystarczy */ }
        go('card');
      } catch (ex) {
        fail(ex.message);
        btn.disabled = false; btn.textContent = 'Załóż kartę';
      }
    });
  }

  // ---------- powrót do karty kodem SMS ----------
  function renderSmsLogin(phone) {
    nav.hidden = true;
    document.getElementById('app').classList.remove('app--nav');
    main.innerHTML = `
      <div class="center" style="display:flex;flex-direction:column;align-items:center;gap:10px;padding-top:6px">
        <img src="img/mark.png" alt="" style="width:96px;height:96px">
        <span class="eyebrow eyebrow--gold">Karta rytuałów</span>
        <h1>Wróć do swojej karty</h1>
      </div>
      <form class="panel" id="smsForm" novalidate>
        <div class="field"><label for="sPhone">Numer telefonu z karty</label><input class="input" id="sPhone" type="tel" autocomplete="tel" inputmode="tel" placeholder="np. 600 000 000" value="${esc(phone || '')}"></div>
        <p class="error" id="sErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="sBtn">Wyślij kod SMS</button>
      </form>
      <button class="linkbtn" id="sBack" style="align-self:center">Wróć</button>
      <p class="small center">Na karcie nie ma telefonu albo SMS nie przychodzi? Poproś w studiu o link do swojej karty.</p>`;
    $('#sBack').addEventListener('click', () => renderJoin());
    $('#smsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const num = $('#sPhone').value.trim();
      const err = $('#sErr');
      if (num.replace(/\D/g, '').length < 9) { err.textContent = 'Wpisz numer komórki, np. 600 000 000.'; err.hidden = false; return; }
      const btn = $('#sBtn'); btn.disabled = true; btn.textContent = 'Wysyłam…';
      try {
        const r = await Api.smsLoginSend(num);
        renderSmsCode(num);
        if (r && r.demoCode) toast('Tryb pokazowy: kod to ' + r.demoCode + '.');
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
        btn.disabled = false; btn.textContent = 'Wyślij kod SMS';
      }
    });
  }

  function renderSmsCode(phone) {
    main.innerHTML = `
      <div class="center" style="display:flex;flex-direction:column;align-items:center;gap:10px;padding-top:6px">
        <img src="img/mark.png" alt="" style="width:96px;height:96px">
        <span class="eyebrow eyebrow--gold">Karta rytuałów</span>
        <h1>Wpisz kod z SMS-a</h1>
        <p class="lead">Jeśli numer ${esc(phone)} jest zapisany na karcie, SMS z kodem przyjdzie w ciągu minuty. Kod jest ważny 10 minut.</p>
      </div>
      <form class="panel" id="codeForm" novalidate>
        <div class="field"><label for="sCode">Kod z SMS-a</label><input class="input" id="sCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 cyfr" style="letter-spacing:.3em;font-size:22px;text-align:center"></div>
        <p class="error" id="cErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="cBtn">Zaloguj</button>
      </form>
      <div class="btn-row" style="justify-content:center">
        <button class="linkbtn" id="cAgain">Wyślij kod ponownie</button>
        <button class="linkbtn" id="cChange">Zmień numer</button>
      </div>
      <p class="small center">SMS nie przychodzi? Poproś w studiu o link do swojej karty.</p>`;
    $('#sCode').focus();
    $('#cChange').addEventListener('click', () => renderSmsLogin(phone));
    $('#cAgain').addEventListener('click', async () => {
      try { const r = await Api.smsLoginSend(phone); toast(r && r.demoCode ? 'Tryb pokazowy: kod to ' + r.demoCode + '.' : 'Wysłałam nowy kod.'); } catch (ex) { toast(ex.message); }
    });
    $('#codeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('#sCode').value.replace(/\D/g, '');
      const err = $('#cErr');
      if (code.length !== 6) { err.textContent = 'Kod ma 6 cyfr.'; err.hidden = false; return; }
      const btn = $('#cBtn'); btn.disabled = true; btn.textContent = 'Sprawdzam…';
      try {
        const cards = await Api.smsLoginVerify(phone, code);
        if (!cards.length) throw new Error('Nie znalazłam karty z tym numerem. Poproś w studiu o link do swojej karty.');
        if (cards.length === 1) return openFound(cards[0].token);
        renderChooseCard(cards);
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
        btn.disabled = false; btn.textContent = 'Zaloguj';
      }
    });
  }

  // kilka kart z tym samym numerem (np. mama i córka)
  function renderChooseCard(cards) {
    main.innerHTML = `
      <h1>Która karta jest Twoja?</h1>
      <p class="lead">Na ten numer zapisanych jest kilka kart.</p>
      <div class="panel panel--tight">${cards.map((c, i) => `<button class="list-row" data-pick="${i}" style="width:100%;background:none;border:none;color:inherit;text-align:left;padding:14px 4px"><span>${esc(c.name)}</span><span>${c.stamps} / 10</span></button>`).join('')}</div>`;
    main.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => openFound(cards[+b.dataset.pick].token)));
  }

  function openFound(token) {
    CardStore.set(token);
    history.replaceState(null, '', location.pathname);
    start().then(() => { if (card) toast('Witaj ponownie, ' + firstName() + '!'); });
  }

  // ---------- nawigacja ----------
  function go(name) {
    if (name === 'qr') name = 'promo'; // stare linki do „Mój kod”
    const toGap = name === 'wolne';    // powiadomienie o wolnym terminie
    if (name === 'pakiet' && !packages().length) name = 'rytualy';
    if (!['card', 'bday', 'promo', 'req', 'rytualy', 'pakiet'].includes(name)) name = 'card';
    screen = name;
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    nav.hidden = false;
    document.getElementById('app').classList.add('app--nav');
    nav.querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', b.dataset.go === name ? 'page' : 'false'));
    render();
    window.scrollTo(0, 0);
    const gb = toGap && $('#gapBox');
    if (gb) gb.scrollIntoView({ block: 'start' });
    if (name === 'promo') markPromosSeen();
    setPolling(30000);
  }
  nav.addEventListener('click', (e) => { const b = e.target.closest('button[data-go]'); if (b) go(b.dataset.go); });

  function render(animate) {
    if (screen === 'bday') return renderBday();
    if (screen === 'promo') return renderPromo();
    if (screen === 'req') return renderRequest();
    if (screen === 'rytualy') return renderRituals();
    if (screen === 'pakiet') return renderPackage();
    return renderCard(animate);
  }

  // ---------- karta ----------
  function renderCard(animate) {
    loadConsent();
    loadReview();
    const p = UI.progressText(card.stamps);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    let install = '';
    if (!standalone) {
      if (installEvt) install = '<div class="install"><img src="img/mark-96.png" alt="" width="40" height="40"><span style="flex:1">Dodaj kartę do ekranu telefonu, będzie zawsze pod ręką.</span><button class="btn btn--line btn--sm" id="installBtn">Dodaj</button></div>';
      else if (ios) install = '<div class="install"><img src="img/mark-96.png" alt="" width="40" height="40"><span>Dodaj kartę do ekranu telefonu: stuknij <b>Udostępnij</b> ⬆︎, a potem <b>Do ekranu początkowego</b>.</span></div>';
    }
    const pushOffer = pushSupported() && Notification.permission === 'default';
    const pushBox = pushOffer ? '<section class="panel panel--gold" style="gap:10px" aria-label="Powiadomienia"><span class="strong" style="font-size:17px">Włącz powiadomienia</span><span class="small" style="color:var(--text-2)">Dostaniesz przypomnienie o wizycie, nowej pieczątce i prezencie urodzinowym −20%. Po stuknięciu telefon zapyta o zgodę: wybierz <b>Zezwól</b>.</span><button class="btn btn--gold" id="pushBtn">Włącz powiadomienia</button></section>'
      : STANDALONE && IOS && CFG.PUSH_PUBLIC_KEY && !('PushManager' in window) ? '<div class="hint">Powiadomienia na iPhonie działają od iOS 16.4. Zaktualizuj system w Ustawieniach, a potem otwórz kartę z ikony.</div>' : '';
    const consentBox = !consentAsked() && card.phone && myConsent === false ? `<section class="panel" style="gap:10px" aria-label="Zgoda na SMS"><span class="small">${esc(CONSENT_TEXT)}</span><div class="btn-row"><button class="btn btn--ghost btn--sm" id="consentNo">Nie, dziękuję</button><button class="btn btn--gold btn--sm" id="consentYes">Zgadzam się</button></div></section>` : '';
    const visits = Rules.rituals(allVisits || card.visits).slice(0, 3);
    const pkg = packages()[0];
    const pkgTile = pkg && (!pkg.done || pkg.planned.length) && !pkg.closed ? `<button class="panel panel--gold" data-go="pakiet" style="text-align:left;color:inherit;cursor:pointer;gap:4px"><span class="eyebrow eyebrow--gold">Twój pakiet${pkg.service && !pkg.fromShop ? ' · ' + esc(cleanService(pkg.service)) : ''}</span><span class="strong" style="font-size:17px">${pkgHead(pkg)} →</span></button>` : '';
    const upcoming = card.upcoming || [];
    const next = upcoming.length ? `<section class="panel" style="gap:6px" aria-label="Najbliższa wizyta">
        <span class="eyebrow eyebrow--gold">${upcoming.length > 1 ? 'Twoje najbliższe wizyty' : 'Twoja najbliższa wizyta'}</span>
        ${upcoming.map((u, i) => `<div style="display:flex;flex-direction:column;gap:2px${i ? ';padding-top:8px;border-top:1px solid var(--line-soft)' : ''}"><span class="strong" style="font-size:${i ? 15 : 17}px">${esc(visitWhen(u))}</span>${u.service ? '<span class="small" style="color:var(--text-2)">' + esc(cleanService(u.service)) + '</span>' : ''}
          ${u.moving
            ? '<span class="small gold">Prośba o przełożenie wysłana. Ten termin zostaje, dopóki nie potwierdzę nowego.</span>'
            : `<div class="btn-row" style="margin-top:6px"><button class="btn btn--line btn--sm" data-visit-move="${u.id}">Przełóż</button><button class="btn btn--ghost btn--sm" data-visit-cancel="${u.id}">Odwołaj</button></div>`}</div>`).join('')}
      </section>` : '';
    const reqBox = requestsBox();
    const lastVisit = visits.find((v) => ['stamp', 'package_buy', 'package_visit', 'voucher', 'birthday'].includes(v.kind));
    const recentVisit = lastVisit && Date.now() - new Date(lastVisit.created_at) < 7 * 864e5;
    // Opinia w Google: okienko widać zawsze (wcześniej tylko 7 dni po wizycie).
    // Po oznaczeniu „Już wystawiłam opinię” zostaje podziękowanie z linkiem do opinii.
    const rv = myReview || {};
    // Google nie pozwala wpisać tekstu do opinii z linku, więc podpowiadam nazwę ostatniego rytuału i kopiuję ją po kliknięciu.
    const reviewSvc = (() => { const v = visits.find((x) => x.service && x.kind !== 'package_buy'); return v ? cleanService(v.service) : ''; })();
    const reviewTip = reviewSvc ? `<span class="small" style="color:var(--text-2)">Jeśli zechcesz, wspomnij w opinii nazwę rytuału: <span class="gold">${esc(reviewSvc)}</span>. Po stuknięciu w przycisk skopiuję ją, wystarczy wkleić.</span>` : '';
    const reviewHead = recentVisit ? 'Jak było' + (lastVisit.service ? ' na rytuale ' + esc(cleanService(lastVisit.service)) : ' na wizycie') + '?' : 'Podzielisz się wrażeniami?';
    const review = !CFG.GOOGLE_REVIEW_URL ? '' : rv.done
      ? `<section class="panel" style="gap:8px" aria-label="Opinia w Google"><span class="eyebrow eyebrow--gold">Twoja opinia w Google</span><span class="strong">Dziękuję za Twoją opinię!</span><span class="small" style="color:var(--text-2)">Każde Twoje słowo jest dla mnie cenne. Po kolejnym rytuale zawsze możesz do niej wrócić i coś dopisać.</span><a class="btn btn--line btn--sm" href="${esc(CFG.GOOGLE_REVIEW_URL)}" target="_blank" rel="noopener">Otwórz opinię w Google</a></section>`
      : `<section class="panel panel--gold" style="gap:10px" aria-label="Opinia w Google"><span class="eyebrow eyebrow--gold">Twoja opinia w Google</span><span class="strong" style="font-size:17px">${reviewHead}</span><span class="small" style="color:var(--text-2)">Podziel się opinią, taką, jaka naprawdę jest. Każda, pozytywna czy krytyczna, ma dla mnie ogromną wartość. To zajmie tylko chwilę.</span>${reviewTip}${rv.stamp ? '<span class="small gold">W podziękowaniu za Twój czas dopiszę Ci dodatkową pieczątkę.</span>' : ''}<a class="btn btn--gold" id="reviewGo" href="${esc(CFG.GOOGLE_REVIEW_URL)}" target="_blank" rel="noopener">Zostaw opinię w Google</a>${rv.clicked ? `<button class="btn btn--line btn--sm" id="reviewDoneBtn">Już wystawiłam opinię${rv.stamp ? ' (+1 pieczątka)' : ''}</button>` : ''}</section>`;
    const tiles = linkTiles();
    const welcome = card.ref_welcome ? `<section class="panel panel--gold" style="gap:6px"><span class="eyebrow eyebrow--gold">Z polecenia${card.referred_by_name ? ' · ' + esc(card.referred_by_name.split(/\s+/)[0]) : ''}</span><span class="strong" style="font-size:17px">Twój pierwszy rytuał: −10%</span><span class="small" style="color:var(--text-2)">Rabat naliczę przy płatności.</span></section>` : '';
    const refCount = card.ref_count || 0, refDone = card.ref_rewarded || 0;
    const refer = refCount || card.bonus_stamps ? `<section class="panel" style="gap:8px" aria-label="${refCount ? 'Twoje polecenia' : 'Dodatkowe pieczątki'}">
        <span class="eyebrow eyebrow--gold">${refCount ? 'Twoje polecenia' : 'Dodatkowe pieczątki'}</span>
        ${refCount ? `<span class="small">Zaproszone koleżanki: ${refCount} · ${refDone ? 'pieczątki za polecenie: ' + refDone : 'czekam na ich pierwszą wizytę'}</span>` : ''}
        ${card.bonus_stamps ? `<span class="small gold">Czeka na Ciebie ${card.bonus_stamps} ${UI.plural(card.bonus_stamps, 'dodatkowa pieczątka', 'dodatkowe pieczątki', 'dodatkowych pieczątek')}. Dopiszę ${card.bonus_stamps > 1 ? 'je' : 'ją'} po Twoim najbliższym rytuale, żeby nie przepadł Ci rabat.</span>` : ''}
      </section>` : '';
    const walletOn = CFG.GOOGLE_WALLET === true || (CFG.GOOGLE_WALLET === 'test' && (CFG.GOOGLE_WALLET_TEST_CARDS || []).includes(card.code));
    const wallet = walletOn && !Api.demo && /android/i.test(navigator.userAgent)
      ? '<button class="gwallet" id="gwalletBtn" type="button" aria-label="Dodaj do Portfela Google"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" fill="#fff"/><path d="M3 9h18" stroke="#1f1f1f" stroke-width="1.6"/><rect x="14" y="12" width="5" height="3" rx="1.5" fill="#1f1f1f"/></svg><span>Dodaj do Portfela Google</span></button><p class="small center" id="gwalletErr" role="alert" hidden></p>'
      : '';
    main.innerHTML = `
      <div class="hello"><small>${UI.greeting()},</small><h1>${esc(firstName())}</h1></div>
      ${gapBox()}
      ${pushBox}
      ${consentBox}
      ${welcome}
      ${card.bday_today && card.birthday_used_year !== Rules.todayPL().y ? '<button class="panel panel--gold bday-today" data-go="bday" style="text-align:left;color:inherit;cursor:pointer"><span class="eyebrow eyebrow--gold">Wszystkiego najpiękniejszego!</span><span class="strong" style="font-size:17px">Dziś masz −20% na dowolny rytuał →</span></button>' : ''}
      <section class="panel" aria-label="Karta rytuałów">
        <div class="row"><span class="eyebrow eyebrow--gold">Karta rytuałów</span><span class="strong" style="font-size:15px">${card.stamps} / 10</span></div>
        ${UI.stampGrid(card.stamps, { animate })}
        <div class="divider"><span class="strong gold">${esc(p.head)}</span><span class="small" style="font-size:14px;color:var(--text-2)">${esc(p.sub)}</span></div>
        <div class="chips"><span><strong>5. rytuał</strong> −15%</span><span><strong>10. rytuał</strong> −30%</span></div>
        ${card.cards_completed ? '<span class="small">Ukończone karty: ' + card.cards_completed + '. Dziękuję, że jesteś!</span>' : ''}
      </section>
      ${pkgTile}
      ${next}
      ${reqBox}
      ${CFG.WOLNE_OKIENKO_URL ? `<a class="btn btn--gold btn--two" id="woBtn" href="${esc(CFG.WOLNE_OKIENKO_URL)}" target="_blank" rel="noopener"><span>Umów wizytę online</span><small>Zobacz wolne godziny i zarezerwuj od razu.</small></a>` : ''}
      <button class="btn ${CFG.WOLNE_OKIENKO_URL ? 'btn--line' : 'btn--gold'} btn--two" id="reqBtn"><span>Zapytaj o termin</span><small>Wybierz dzień i rytuał, a ja potwierdzę termin.</small></button>
      ${review}
      ${wallet}
      ${tiles}
      ${install}
      ${visits.length ? `<section style="display:flex;flex-direction:column;gap:10px"><span class="eyebrow">Ostatnie rytuały</span><div class="panel panel--tight">${visits.map(ritualRow).join('')}</div><button class="btn btn--ghost btn--sm" data-go="rytualy">Wszystkie moje rytuały →</button></section>` : ''}
      ${refer}
      <p class="small center">Wizyty z zakupionego pakietu nie dają pieczątek, bo pakiet ma już cenę promocyjną. Pieczątkę dostajesz za zakup pakietu.</p>
      ${pushStatusBox()}
      <p class="small center">${esc(CFG.ADDRESS)} · <a href="tel:${esc(CFG.PHONE.replace(/\s/g, ''))}">${esc(CFG.PHONE)}</a></p>
      ${myConsent !== null && !consentBox ? `<label class="check"><input type="checkbox" id="qConsent" ${myConsent ? 'checked' : ''}> <span>${esc(CONSENT_TEXT)}</span></label>` : ''}
      <p class="small center">Numer karty: <span class="strong">${esc(card.code)}</span>. Zmieniasz telefon? Poproś w studiu o link do swojej karty, a wszystkie pieczątki przejdą na nowy telefon.</p>
      <button class="linkbtn" id="forgetBtn" style="align-self:center;color:var(--muted)">Wyloguj z karty na tym urządzeniu</button>`;
    $('#forgetBtn').addEventListener('click', forgetCard);
    const rg = $('#reviewGo');
    if (rg) rg.addEventListener('click', () => { if (reviewSvc && navigator.clipboard) navigator.clipboard.writeText(reviewSvc).then(() => UI.toast('Skopiowałam nazwę rytuału: ' + reviewSvc + '. Możesz ją wkleić w opinii.')).catch(() => {}); });
    if (rg) rg.addEventListener('click', () => { Api.markMyReview(CardStore.get(), 'clicked').then((r) => { myReview = r; setTimeout(render, 800); }).catch(() => {}); });
    const rd = $('#reviewDoneBtn');
    if (rd) rd.addEventListener('click', () => { Api.markMyReview(CardStore.get(), 'done').then(async (r) => { const st = myReview && myReview.stamp; myReview = r; try { card = (await Api.getMyCard(CardStore.get())) || card; } catch (e2) { /* zostaje stara karta */ } UI.toast(st ? 'Dziękuję za opinię! Pieczątka dopisana.' : 'Dziękuję za opinię!'); render(); }).catch(() => UI.toast('Nie udało się zapisać. Spróbuj za chwilę.')); });
    const qc = $('#qConsent');
    if (qc) qc.addEventListener('change', () => answerConsent(qc.checked));
    const ib = $('#installBtn');
    if (ib) ib.addEventListener('click', async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); });
    const pb = $('#pushBtn');
    if (pb) pb.addEventListener('click', enablePush);
    const cy = $('#consentYes'), cn = $('#consentNo');
    if (cy) cy.addEventListener('click', () => answerConsent(true));
    if (cn) cn.addEventListener('click', () => answerConsent(false));
    const rb = $('#referBtn');
    if (rb) rb.addEventListener('click', shareInvite);
    const gw = $('#gwalletBtn');
    if (gw) gw.addEventListener('click', addToGoogleWallet);
    main.querySelectorAll('button[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
    const pb2 = $('#pushBtn2');
    if (pb2) pb2.addEventListener('click', enablePush);
    $('#reqBtn').addEventListener('click', () => { retryOf = null; moveOf = null; reqDay = null; go('req'); });
    main.querySelectorAll('[data-visit-cancel]').forEach((b) => b.addEventListener('click', () => cancelVisit(+b.dataset.visitCancel)));
    main.querySelectorAll('[data-visit-move]').forEach((b) => b.addEventListener('click', () => moveVisit(+b.dataset.visitMove)));
    main.querySelectorAll('[data-req-cancel]').forEach((b) => b.addEventListener('click', () => cancelRequest(+b.dataset.reqCancel)));
    main.querySelectorAll('[data-req-again]').forEach((b) => b.addEventListener('click', () => { retryOf = null; moveOf = null; reqDay = null; go('req'); }));
    main.querySelectorAll('[data-req-retry]').forEach((b) => b.addEventListener('click', () => { retryOf = +b.dataset.reqRetry; moveOf = null; reqDay = null; go('req'); }));
    main.querySelectorAll('[data-req-pick]').forEach((b) => b.addEventListener('click', () => pickSlot(+b.dataset.reqPick, b.dataset.at)));
    main.querySelectorAll('[data-gap-at]').forEach((b) => b.addEventListener('click', () => {
      gapPick = { id: +b.dataset.gapId, at: b.dataset.gapAt, max: +b.dataset.gapMax };
      render();
      const sel = $('#gService'); if (sel) sel.focus();
    }));
    const gt = $('#gapTakeBtn');
    if (gt) gt.addEventListener('click', takeGap);
  }

  // ---------- wolny termin (po odwołaniu albo luka w grafiku): kto pierwszy, ten lepszy ----------
  async function loadGaps() {
    try { gaps = (await Api.myGapOffers(CardStore.get())) || []; } catch (e) { gaps = []; } // baza jeszcze bez wolnych terminów
    if (gapPick && !gaps.some((g) => g.id === gapPick.id && g.starts.some((x) => x.at === gapPick.at))) gapPick = null;
  }
  const hm = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
  const gapDay = (d) => (d === Rules.dayPL(0) ? 'Dziś · ' : d === Rules.dayPL(1) ? 'Jutro · ' : '') + dayName(d);
  function gapFits(g, max) {
    return (CFG.SERVICES || []).filter((x) => ((g.durations || {})[x] || g.default_min || 60) <= max);
  }
  function gapBox() {
    if (!gaps.length) return '';
    const days = [...new Set(gaps.map((g) => g.day))];
    const pick = gapPick && gaps.find((g) => g.id === gapPick.id);
    return `<section class="panel panel--gold" style="gap:10px" id="gapBox" aria-label="Wolny termin">
      <span class="eyebrow eyebrow--gold">Zwolnił się termin · kto pierwszy, ten lepszy</span>
      <span class="small" style="color:var(--text-2)">Wybierz godzinę i rytuał. Termin jest Twój od razu, a po wizycie dostaniesz <b>dodatkową pieczątkę</b>.</span>
      ${days.map((d) => {
        const seen = new Set();
        const starts = gaps.filter((g) => g.day === d).flatMap((g) => g.starts.map((x) => Object.assign({ id: g.id }, x)))
          .filter((x) => !seen.has(x.at) && seen.add(x.at)).sort((a, b) => a.at.localeCompare(b.at));
        return `<div style="display:flex;flex-direction:column;gap:8px">
          <span class="strong" style="font-size:17px">${esc(gapDay(d).replace(/^./, (ch) => ch.toUpperCase()))}</span>
          <div class="chips" role="radiogroup" aria-label="Wolne godziny" style="flex-wrap:wrap">${starts.map((x) => `<button type="button" class="pick" role="radio" aria-checked="${!!gapPick && gapPick.at === x.at}" data-gap-id="${x.id}" data-gap-at="${esc(x.at)}" data-gap-max="${x.max}" style="min-height:44px;padding:8px 14px">${esc(hm(x.at))}</button>`).join('')}</div>
        </div>`;
      }).join('')}
      ${pick ? (() => {
        const fits = gapFits(pick, gapPick.max);
        return fits.length ? `<div class="field"><label for="gService">Rytuał o ${esc(hm(gapPick.at))} (zmieści się do ${gapPick.max} min)</label><select class="input" id="gService">${fits.map((x) => `<option>${esc(x)}</option>`).join('')}</select></div>
          <button class="btn btn--gold" id="gapTakeBtn">Biorę ${esc(hm(gapPick.at))}</button>`
          : '<span class="small">O tej godzinie zmieści się tylko krótki rytuał. Zadzwoń, dobiorę coś dla Ciebie: <a href="tel:' + esc(CFG.PHONE.replace(/\s/g, '')) + '">' + esc(CFG.PHONE) + '</a></span>';
      })() : ''}
    </section>`;
  }
  async function takeGap() {
    const sel = $('#gService'), btn = $('#gapTakeBtn');
    if (!gapPick || !sel) return;
    btn.disabled = true; btn.textContent = 'Rezerwuję…';
    try {
      const r = await Api.gapTake(CardStore.get(), gapPick.id, gapPick.at, sel.value);
      gapPick = null;
      try { card = (await Api.getMyCard(CardStore.get())) || card; } catch (e2) { /* zostaje stara karta */ }
      toast('Termin jest Twój: ' + slotLabel(r.start_at) + '. Dodatkową pieczątkę dopiszę po wizycie.', 'reward');
    } catch (e) { toast(e.message, 'error'); }
    await loadGaps();
    render();
  }

  // ---------- prośba o termin (dla klientek bez Booksy) ----------
  const PART = { any: 'dowolna pora', morning: 'rano (do 12:00)', midday: 'w południe (12–16)', evening: 'po 16:00' };
  const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Warsaw' });
  const dayName = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  async function loadRequests() {
    try { requests = (await Api.myRequests(CardStore.get())) || []; } catch (e) { requests = []; } // baza jeszcze bez próśb
  }

  // prośby czekające, propozycje wolnych godzin i odpowiedzi „termin nie pasuje” (potwierdzone są już w „najbliższych wizytach”)
  const slotLabel = (iso) => dayName(dayOf(iso)) + ', ' + new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
  function requestsBox() {
    const open = requests.filter((r) => r.status === 'new');
    const declined = requests.filter((r) => r.status === 'declined');
    const suggested = requests.filter((r) => r.status === 'suggested');
    if (!open.length && !declined.length && !suggested.length) return '';
    const when = (r) => dayName(r.pref_day) + ', ' + (r.pref_time ? 'ok. ' + r.pref_time : PART[r.pref_part]);
    const sug = suggested.map((r) => `<section class="panel panel--gold" style="gap:8px" aria-label="Wolne godziny">
        <span class="eyebrow eyebrow--gold">Ten termin jest zajęty</span>
        <span class="small" style="color:var(--text-2)">${esc(r.service || 'Rytuał')} · ${esc(when(r))}</span>
        <span class="strong">Najbliższe wolne godziny. Wybierz jedną, a potwierdzę ją:</span>
        ${(r.suggestions || []).map((iso) => `<button class="btn btn--line btn--sm" data-req-pick="${r.id}" data-at="${esc(iso)}">${esc(slotLabel(iso).replace(/^./, (ch) => ch.toUpperCase()))}</button>`).join('')}
        <div class="btn-row" style="margin-top:2px">
          <button class="btn btn--ghost btn--sm" data-req-retry="${r.id}">Inny dzień</button>
          <button class="btn btn--ghost btn--sm" data-req-cancel="${r.id}">Anuluj</button>
        </div>
      </section>`).join('');
    if (!open.length && !declined.length) return sug;
    return sug + `<section class="panel${declined.length ? ' panel--gold' : ''}" style="gap:8px" aria-label="Prośby o termin">
      ${open.map((r, i) => `<div style="display:flex;flex-direction:column;gap:3px${i ? ';padding-top:8px;border-top:1px solid var(--line-soft)' : ''}">
        <span class="eyebrow eyebrow--gold">${r.move_of ? 'Przełożenie wizyty' : 'Prośba o termin'} · ${r.attempt === 2 ? 'sprawdzę i odezwę się' : 'czeka na potwierdzenie'}</span>
        <span class="strong">${esc(when(r))}</span>
        <span class="small" style="color:var(--text-2)">${esc(r.service || 'Rytuał do ustalenia')} · oddzwonię na ${esc(r.phone)}</span>
        <button class="linkbtn" data-req-cancel="${r.id}" style="align-self:flex-start;color:var(--muted)">Anuluj prośbę</button>
      </div>`).join('')}
      ${declined.map((r, i) => `<div style="display:flex;flex-direction:column;gap:3px${i || open.length ? ';padding-top:8px;border-top:1px solid var(--line-soft)' : ''}">
        <span class="eyebrow eyebrow--gold">${r.move_of ? 'Odpowiedź na prośbę o przełożenie' : 'Odpowiedź na prośbę o termin'}</span>
        <span class="small" style="color:var(--text-2)">${esc(when(r))}</span>
        <span class="strong">${esc(r.reply || 'Ten termin jest niestety zajęty.')}</span>
        <button class="btn btn--line btn--sm" data-req-again="1" style="margin-top:4px">Zapytaj o inny termin</button>
      </div>`).join('')}
    </section>`;
  }

  async function pickSlot(id, at) {
    try {
      const r = await Api.requestPick(CardStore.get(), id, at);
      toast(r.conflict ? 'Ta godzina właśnie się zajęła. Sprawdzę i odezwę się.' : 'Dziękuję! Potwierdzę ' + slotLabel(at) + '.', 'reward');
    } catch (e) { toast(e.message, 'error'); }
    await loadRequests();
    render();
  }

  // odwołanie wizyty umówionej przez aplikację: znika z planu studia, studio dostaje powiadomienie
  async function cancelVisit(id) {
    const u = (card.upcoming || []).find((x) => x.id === id);
    if (!u) return;
    const what = visitWhen(u).replace(/^./, (ch) => ch.toLowerCase()) + (u.service ? ', ' + cleanService(u.service) : '');
    const msg = lateVisit(u)
      ? 'Odwołać wizytę: ' + what + '?\n\n' + LATE_TEXT
      : 'Odwołać wizytę: ' + what + '?';
    if (!(await askPre(msg, lateVisit(u) ? 'Odwołaj mimo to' : 'Odwołaj wizytę', 'Zostaw wizytę'))) return;
    try {
      await Api.visitCancel(CardStore.get(), id);
      card.upcoming = (card.upcoming || []).filter((x) => x.id !== id);
      toast('Wizyta odwołana. Dziękuję, że dajesz znać.');
    } catch (e) { toast(e.message, 'error'); }
    await loadRequests();
    render();
  }

  // Regulamin wizyt pkt 5: odwołanie albo przełożenie później niż 24 h przed wizytą = wizyta nieodbyta
  const LATE_TEXT = 'Do wizyty zostało mniej niż 24 godziny. Zgodnie z Regulaminem wizyt odwołanie albo przełożenie wizyty tak późno liczy się jako wizyta nieodbyta. Dwie nieodbyte wizyty w roku kalendarzowym oznaczają zadatek 50% ceny rytuału przy kolejnej rezerwacji.';
  function lateVisit(u) {
    const at = u.start_at ? new Date(u.start_at) : new Date(u.day + 'T09:00:00');
    return at - Date.now() < 24 * 36e5;
  }
  // pytanie z akapitami, przycisk „tak” na górze, „zostaw” pod nim
  function askPre(text, okLabel, keepLabel) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'ask';
      wrap.setAttribute('role', 'alertdialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.innerHTML = '<div class="ask__box"><p style="white-space:pre-line">' + esc(text) + '</p><div style="display:flex;flex-direction:column;gap:8px">'
        + '<button class="btn btn--line" data-a="1">' + esc(okLabel) + '</button>'
        + '<button class="btn btn--gold" data-a="0">' + esc(keepLabel) + '</button></div></div>';
      document.body.appendChild(wrap);
      const done = (v) => { wrap.remove(); resolve(v); };
      wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) done(b.dataset.a === '1'); else if (e.target === wrap) done(false); });
      wrap.querySelector('[data-a="0"]').focus();
    });
  }
  // przełożenie później niż 24 h przed wizytą: najpierw uprzedzenie
  async function moveVisit(id) {
    const u = (card.upcoming || []).find((x) => x.id === id);
    if (!u) return;
    if (lateVisit(u) && !(await askPre('Przełożyć wizytę: ' + visitWhen(u).replace(/^./, (ch) => ch.toLowerCase()) + '?\n\n' + LATE_TEXT, 'Przełóż mimo to', 'Zostaw wizytę'))) return;
    retryOf = null; moveOf = id; reqDay = null; go('req');
  }

  async function cancelRequest(id) {
    if (!(await UI.ask('Anulować tę prośbę o termin?', 'Anuluj prośbę'))) return;
    try { await Api.requestCancel(CardStore.get(), id); toast('Prośba anulowana.'); } catch (e) { toast(e.message, 'error'); }
    await loadRequests();
    render();
  }

  function renderRequest() {
    const services = ['Nie wiem, doradź mi', ...(CFG.SERVICES || [])];
    // wizyta z pakietu: aplikacja sama nadaje numer (kolejny po odbytych i już umówionych)
    const pk = packages()[0];
    const pkOpen = pk && !pk.closed && pk.size && (pk.used.length + pk.planned.length) < pk.size;
    const pkBase = pk ? cleanService(pk.service || '').replace(/\s*[—–-]?\s*\d+\s*wizyt\w*/i, '').trim() : '';
    const pkNo = pkOpen ? pk.used.length + pk.planned.length + 1 : 0;
    let pkVal = pkOpen ? ('WIZYTY Pakietowe ' + pkBase + ' (' + pkNo + ' z ' + pk.size + ')').slice(0, 80) : 'WIZYTY Pakietowe';
    let pkLabel = pkOpen ? 'Wizyta z pakietu' + (pkBase ? ' ' + pkBase : '') + ' · ' + pkNo + ' z ' + pk.size : 'Wizyta z pakietu (napisz w wiadomości, która)';
    const parts = Object.keys(PART);
    const moving = moveOf && (card.upcoming || []).find((u) => u.id === moveOf);
    if (moveOf && !moving) moveOf = null;
    // przekładana wizyta z pakietu zostaje tą samą wizytą (ten sam numer)
    const movingPk = moving && Rules.pkgFromService(moving.service) && Rules.pkgFromService(moving.service).type === 'visit';
    if (movingPk) { pkVal = moving.service; pkLabel = 'Wizyta z pakietu (ta sama)'; }
    const vouchers = CFG.VOUCHERS || [];
    const svcNow = moving && moving.service ? [...services, ...vouchers].find((x) => x === moving.service || cleanService(x) === cleanService(moving.service)) : null;
    main.innerHTML = `
      <button class="back" id="reqBack">‹ Karta</button>
      <h1>${moving ? 'Przełóż wizytę' : 'Umów wizytę'}</h1>
      <p class="lead" style="margin-top:-6px">${moving ? 'Teraz: ' + esc(visitWhen(moving)) + '. Wybierz nowy dzień i porę. Obecny termin zostaje, dopóki nie potwierdzę nowego. Przełożenie jest bezpłatne najpóźniej 24 godziny przed wizytą.' : retryOf ? 'Wybierz inny dzień albo porę. Sprawdzę ją i odezwę się.' : 'Napisz, kiedy chcesz przyjść. Potwierdzę termin SMS-em, a wizyta pojawi się na Twojej karcie.'}</p>
      <form class="panel" id="reqForm" novalidate>
        <div class="field"><label for="rService">Rytuał</label><select class="input" id="rService">${services.map((x, i) => `<option value="${i ? esc(x) : ''}"${x === svcNow ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="${esc(pkVal)}"${movingPk || (!svcNow && !moving && pkOpen) ? ' selected' : ''}>${esc(pkLabel)}</option>${vouchers.length ? `<optgroup label="Mam voucher (rytuał już opłacony)">${vouchers.map((x) => `<option value="${esc(x)}"${x === svcNow ? ' selected' : ''}>${esc(x)}</option>`).join('')}</optgroup>` : ''}</select></div>
        <div class="panel panel--gold" id="rVoucher" hidden style="padding:12px 14px;gap:8px">
          <span class="eyebrow eyebrow--gold">Twój voucher</span>
          <div class="chips" role="radiogroup" aria-label="Rodzaj vouchera" id="rVKinds" style="flex-wrap:wrap">
            <button type="button" class="pick" role="radio" data-vkind="code" aria-checked="true" style="min-height:44px;padding:8px 12px;flex:1 1 45%">Mam kod</button>
            <button type="button" class="pick" role="radio" data-vkind="paper" aria-checked="false" style="min-height:44px;padding:8px 12px;flex:1 1 45%">Papierowy</button>
          </div>
          <div class="field" id="rVCodeWrap"><label for="rVCode">Kod z vouchera</label><input class="input" id="rVCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="przepisz kod z vouchera" style="text-transform:uppercase"></div>
          <span class="small" id="rVNote" style="color:var(--text-2)">Kod znajdziesz na voucherze w mailu (PDF).</span>
        </div>
        <div class="field"><label for="rDay">Dzień</label><input class="input" id="rDay" type="date" min="${Rules.dayPL(0)}" max="${Rules.dayPL(60)}" value="${reqDay && reqDay >= Rules.dayPL(0) && reqDay <= Rules.dayPL(60) ? reqDay : Rules.dayPL(1)}">
          <div id="rClosed" role="status" hidden style="display:flex;flex-direction:column;gap:8px;margin-top:4px"></div></div>
        <div class="field"><label for="rTime">Konkretna godzina (jeśli chcesz)</label><input class="input" id="rTime" type="time" min="08:00" max="21:00" step="900"></div>
        <div class="field"><span class="label" id="rPartL">Albo pora dnia</span>
          <div class="chips" role="radiogroup" aria-labelledby="rPartL" id="rParts" style="flex-wrap:wrap">${parts.map((k) => `<button type="button" class="pick" role="radio" data-part="${k}" aria-checked="${k === 'any'}" style="min-height:44px;padding:8px 12px;flex:1 1 45%">${esc(PART[k].replace(/^./, (ch) => ch.toUpperCase()))}</button>`).join('')}</div>
        </div>
        <div class="field"><label for="rPhone">Telefon do kontaktu</label><input class="input" id="rPhone" type="tel" autocomplete="tel" placeholder="np. 600 000 000" value="${esc(card.phone || '')}"></div>
        <div class="field"><label for="rMsg">Wiadomość (opcjonalnie)</label><textarea class="input" id="rMsg" rows="3" maxlength="500" placeholder="np. mogę też w sobotę rano"></textarea></div>
        <p class="error" id="rErr" role="alert" hidden></p>
        <button class="btn btn--gold" type="submit" id="rBtn">${moving ? 'Zapytaj o nowy termin' : 'Wyślij prośbę'}</button>
      </form>
      <p class="small center">To jeszcze nie rezerwacja. Termin jest Twój, gdy go potwierdzę. Szybciej: <a href="tel:${esc(CFG.PHONE.replace(/\s/g, ''))}">${esc(CFG.PHONE)}</a></p>`;
    let part = 'any';
    // voucher: kod albo papierowy (przy przełożeniu voucher zostaje przy wizycie, więc pole jest ukryte)
    let vKind = 'code';
    const vSync = () => {
      $('#rVoucher').hidden = !!moving || !Rules.isVoucher($('#rService').value);
      $('#rVKinds').querySelectorAll('[data-vkind]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.vkind === vKind)));
      $('#rVCodeWrap').hidden = vKind !== 'code';
      $('#rVNote').textContent = vKind === 'code' ? 'Kod znajdziesz na voucherze w mailu (PDF).' : 'Weź voucher ze sobą na wizytę.';
    };
    $('#rVKinds').addEventListener('click', (e) => { const b = e.target.closest('[data-vkind]'); if (!b) return; vKind = b.dataset.vkind; vSync(); });
    $('#rService').addEventListener('change', vSync);
    vSync();
    const presetDay = !!reqDay && $('#rDay').value === reqDay;
    $('#reqBack').addEventListener('click', () => { retryOf = null; moveOf = null; reqDay = null; go('card'); });
    $('#rParts').addEventListener('click', (e) => {
      const b = e.target.closest('[data-part]'); if (!b) return;
      part = b.dataset.part;
      $('#rTime').value = ''; // pora dnia zamiast konkretnej godziny
      $('#rParts').querySelectorAll('[data-part]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    });
    // konkretna godzina zastępuje porę dnia: zaznaczenie pory znika, żeby było jasne, co wysyłam
    $('#rTime').addEventListener('input', () => {
      if (!$('#rTime').value) return;
      part = 'any';
      $('#rParts').querySelectorAll('[data-part]').forEach((x) => x.setAttribute('aria-checked', 'false'));
    });
    // dni wolne studia: takiego dnia nie da się wybrać, klientka widzi najbliższe dni otwarte
    let closed = null;
    const isClosed = (d) => !!closed && (closed.days.includes(d) || closed.weekdays.includes(new Date(d + 'T12:00:00').getDay() || 7));
    const openDays = (from, n) => {
      const out = [];
      for (let i = 0; i <= 60 && out.length < n; i++) { const d = Rules.dayPL(i); if (d > from && !isClosed(d)) out.push(d); }
      return out;
    };
    const shortDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' });
    const checkDay = () => {
      const box = $('#rClosed'); if (!box) return;
      const d = $('#rDay').value, off = d && isClosed(d);
      $('#rBtn').disabled = !!off;
      box.hidden = !off;
      if (!off) { box.innerHTML = ''; return; }
      const next = openDays(d, 3);
      box.innerHTML = `<span class="small" style="color:var(--text)">W tym dniu studio jest nieczynne.${next.length ? ' Najbliższe wolne dni:' : ' Zadzwoń, proszę, znajdę dla Ciebie termin.'}</span>
        ${next.length ? `<div class="chips" style="flex-wrap:wrap">${next.map((x) => `<button type="button" class="pick" data-day="${x}" style="min-height:44px;padding:8px 12px;flex:1 1 30%;justify-content:center">${esc(shortDay(x))}</button>`).join('')}</div>` : ''}`;
      box.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { $('#rDay').value = b.dataset.day; checkDay(); }));
    };
    $('#rDay').addEventListener('change', checkDay);
    Api.closedDays(CardStore.get()).then((c) => {
      if (!c || !$('#rDay')) return;
      closed = c;
      // dzień podany z góry (np. urodziny) zostaje: klientka widzi, że studio jest wtedy nieczynne, i najbliższe wolne dni
      if (!presetDay && isClosed($('#rDay').value)) { const n = openDays(Rules.dayPL(0), 1)[0]; if (n) $('#rDay').value = n; }
      checkDay();
    }).catch(() => { /* baza jeszcze bez dni wolnych: sprawdzi studio */ });
    $('#reqForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#rErr');
      const f = { service: $('#rService').value, day: $('#rDay').value, part, time: $('#rTime').value, phone: $('#rPhone').value.trim(), message: $('#rMsg').value, retryOf, moveOf };
      if (!f.day) { err.textContent = 'Wybierz dzień.'; err.hidden = false; return; }
      if (isClosed(f.day)) { checkDay(); return; }
      if (f.phone.replace(/\D/g, '').length < 9) { err.textContent = 'Podaj numer telefonu, żebym mogła oddzwonić.'; err.hidden = false; return; }
      const voucher = !moving && Rules.isVoucher(f.service) ? { code: vKind === 'code' ? Rules.voucherCode($('#rVCode').value) : null, paper: vKind === 'paper' } : null;
      if (voucher && !voucher.paper && !voucher.code) { err.textContent = 'Przepisz kod z vouchera albo zaznacz „Papierowy”.'; err.hidden = false; return; }
      const btn = $('#rBtn'); btn.disabled = true; btn.textContent = 'Wysyłam…';
      try {
        const r = await Api.requestCreate(CardStore.get(), f);
        if (voucher && Api.requestSetVoucher) {
          try { await Api.requestSetVoucher(CardStore.get(), r.id, voucher.code, voucher.paper); }
          catch (ex) {
            // zły albo użyty kod: prośba bez vouchera nie zostaje, klientka poprawia kod
            await Api.requestCancel(CardStore.get(), r.id).catch(() => {});
            throw /could not find the function|schema cache/i.test(ex.message || '') ? new Error('Vouchery w aplikacji jeszcze nie działają. Zadzwoń, proszę: ' + CFG.PHONE) : ex;
          }
        }
        retryOf = null; moveOf = null; reqDay = null;
        await loadRequests();
        try { card = (await Api.getMyCard(CardStore.get())) || card; } catch (e2) { /* zostaje stara karta */ }
        if (r.status === 'suggested') toast('Ten termin jest zajęty. Wybierz jedną z wolnych godzin.');
        else toast(f.moveOf ? 'Prośba o przełożenie wysłana. Odezwę się, żeby potwierdzić nowy termin.' : 'Prośba wysłana. Odezwę się, żeby potwierdzić termin.', 'reward');
        go('card');
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
        btn.disabled = false; btn.textContent = moving ? 'Zapytaj o nowy termin' : 'Wyślij prośbę';
      }
    });
  }

  // zaproszenie: link z kodem karty, wysyłany z telefonu klientki (Messenger, SMS, WhatsApp…)
  async function shareInvite() {
    const base = new URL('./', location.href).href;
    const url = base + '?p=' + encodeURIComponent(card.code);
    const howto = base.replace(/^https?:\/\//, '');
    // link i filmy z instrukcją w samym tekście: tak samo wyglądają w SMS-ie, Messengerze i WhatsAppie
    const text = 'Zapraszam Cię do studia ' + CFG.STUDIO_NAME + '. Z mojego polecenia masz −10% na pierwszy rytuał. Załóż kartę rytuałów tutaj: ' + url
      + '\nFilm, jak dodać kartę do ekranu:\niPhone: ' + howto + 'iphone\nAndroid: ' + howto + 'android';
    if (navigator.share) {
      try { await navigator.share({ title: CFG.STUDIO_NAME, text }); } catch (e) { /* zamknięte okno udostępniania */ }
      return;
    }
    try { await navigator.clipboard.writeText(text); toast('Skopiowałam zaproszenie. Wklej je koleżance w wiadomości.'); }
    catch (e) { location.href = 'sms:?&body=' + encodeURIComponent(text); }
  }

  // Portfel Google: funkcja zapisuje kartę w Google i zwraca link, który otwiera Portfel
  async function addToGoogleWallet() {
    const btn = $('#gwalletBtn');
    const err = $('#gwalletErr');
    btn.disabled = true;
    err.hidden = true;
    try {
      location.href = await Api.googleWalletLink(CardStore.get());
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
    btn.disabled = false;
  }

  // Kafelki z linkami (pokazują się tylko te, które mają adres w config.js)
  const TILE_ICONS = {
    www: '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0c2.5 2.4 3.8 5.4 3.8 9s-1.3 6.6-3.8 9m0-18C9.5 5.4 8.2 8.4 8.2 12s1.3 6.6 3.8 9M3.5 9h17M3.5 15h17"/>',
    voucher: '<path d="M4 9h16v11H4zM3 6h18v3H3zM12 6v14M12 6c-1.5-3-5-3.2-5-1.1C7 6 9.5 6 12 6Zm0 0c1.5-3 5-3.2 5-1.1C17 6 14.5 6 12 6Z"/>',
    fb: '<path d="M14 8h3V4h-3c-2.8 0-4.5 1.8-4.5 4.6V11H7v4h2.5v6h4v-6H16l.6-4h-3.1V9c0-.6.4-1 1-1Z"/>',
    refer: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M18 8v6M15 11h6"/>'
  };
  function linkTiles() {
    const items = [
      [CFG.WEBSITE_URL, 'www', 'Odwiedź stronę', 'rytuały i o mnie'],
      [CFG.VOUCHER_URL, 'voucher', 'Kup voucher', 'prezent dla bliskiej osoby'],
      [CFG.FACEBOOK_URL, 'fb', 'Facebook', 'nowości i promocje'],
      ['#refer', 'refer', 'Poleć koleżance', '−10% dla niej, pieczątka dla Ciebie']
    ].filter((t) => t[0]);
    const svg = (icon) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${TILE_ICONS[icon]}</svg>`;
    return `<nav class="tiles" aria-label="Odkryj więcej">${items.map(([url, icon, title, sub]) => url === '#refer'
      ? `<button class="tile" id="referBtn">${svg(icon)}<span>${title}<small>${sub}</small></span></button>`
      : `<a class="tile" href="${esc(url)}" target="_blank" rel="noopener">${svg(icon)}<span>${title}<small>${sub}</small></span></a>`).join('')}</nav>`;
  }

  // „Jutro, 10:30” / „wtorek, 3 listopada, 15:00” (czas polski)
  function visitWhen(u) {
    const label = u.day === Rules.dayPL(0) ? 'Dziś' : u.day === Rules.dayPL(1) ? 'Jutro'
      : new Date(u.day + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (ch) => ch.toUpperCase());
    const time = u.start_at ? new Date(u.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) : '';
    return label + (time ? ', ' + time : '');
  }
  // nazwa usługi bez ozdobników z Booksy (gwiazdki, emotki)
  function cleanService(s) { return s.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, (ch) => '\u00AE\u00A9\u2122'.includes(ch) ? ch : '').replace(/\s{2,}/g, ' ').trim(); }

  // Zgoda na powiadomienia i zapis subskrypcji na karcie klientki.
  async function enablePush() {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { UI.toast('Powiadomienia wyłączone. Możesz je włączyć później w ustawieniach telefonu.'); return render(); }
      await subscribePush();
    } catch (e) { UI.toast('Nie udało się włączyć powiadomień.'); }
    await checkPush();
    render();
  }
  async function subscribePush(quiet) {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ToBytes(CFG.PUSH_PUBLIC_KEY) });
      await Api.savePushSubscription(CardStore.get(), sub.toJSON());
      if (!quiet) UI.toast('Powiadomienia włączone.');
    } catch (e) { if (!quiet) throw e; }
  }

  // Stan powiadomień na tym telefonie: zgoda systemu + zapisana subskrypcja.
  async function checkPush() {
    try {
      if (!pushSupported() || Notification.permission !== 'granted') { pushOn = false; return; }
      const reg = await navigator.serviceWorker.ready;
      pushOn = !!(await reg.pushManager.getSubscription());
    } catch (e) { pushOn = null; }
  }
  // Ramka na dole karty: zawsze widać, czy powiadomienia działają, i jak je włączyć ponownie.
  function pushStatusBox() {
    if (!CFG.PUSH_PUBLIC_KEY || !STANDALONE) return '';
    const head = (txt) => `<span class="eyebrow">Powiadomienia na tym telefonie</span><span class="strong">${txt}</span>`;
    if (!('Notification' in window) || !('PushManager' in window)) {
      return IOS ? `<section class="panel" style="gap:8px">${head('Niedostępne')}<span class="small">Powiadomienia na iPhonie działają od iOS 16.4. Zaktualizuj system w <b>Ustawieniach</b>, a potem otwórz kartę z ikony.</span></section>` : '';
    }
    const perm = Notification.permission;
    if (perm === 'granted' && pushOn !== false) return `<section class="panel" style="gap:6px">${head('<span class="gold">Włączone ✓</span>')}<span class="small">Dostaniesz przypomnienie o wizycie, nowej pieczątce i prezencie urodzinowym.</span></section>`;
    if (perm === 'denied') {
      const how = IOS
        ? 'Otwórz <b>Ustawienia</b> iPhone’a → <b>Powiadomienia</b> → na liście aplikacji stuknij <b>Karta rytuałów</b> (nazwa ikony karty) → włącz <b>Zezwalaj na powiadomienia</b>. Potem wróć do karty.'
        : 'Przytrzymaj ikonę karty na ekranie telefonu → <b>Informacje o aplikacji</b> (ⓘ) → <b>Powiadomienia</b> → włącz. Potem wróć do karty.';
      return `<section class="panel" style="gap:8px">${head('Wyłączone')}<span class="small">Telefon blokuje powiadomienia z karty, więc nie przypomnę Ci o wizycie ani o prezencie urodzinowym. Aby je włączyć ponownie:</span><span class="small">${how}</span></section>`;
    }
    if (perm === 'default' && pushSupported()) return ''; // na górze karty jest już przycisk „Włącz powiadomienia”
    return `<section class="panel" style="gap:8px">${head('Wyłączone')}<span class="small">Po stuknięciu telefon zapyta o zgodę: wybierz <b>Zezwól</b>.</span><button class="btn btn--gold btn--sm" id="pushBtn2">Włącz powiadomienia</button></section>`;
  }

  // przycisk „Umów kolejny rytuał” na zakładkach Rytuały i Pakiet: umawianie w aplikacji
  function bookBtn() { const b = main.querySelector('[data-book]'); if (b) b.addEventListener('click', () => { retryOf = null; moveOf = null; reqDay = null; go('req'); }); }

  // ---------- moje rytuały i pakiet ----------
  async function loadVisits() {
    const [v, pl] = await Promise.all([
      Api.myVisits(CardStore.get()).catch(() => undefined),
      Api.myPlanned ? Api.myPlanned(CardStore.get()).catch(() => undefined) : undefined
    ]);
    if (v !== undefined) allVisits = v; // bez nowej funkcji w bazie: ostatnie wizyty z karty
    if (pl !== undefined) allPlanned = pl; // bez nowej funkcji: najbliższe wizyty z karty
    navTabs();
  }
  const packages = () => Rules.packages(allVisits || (card && card.visits) || [], allPlanned || (card && card.upcoming) || []);
  function navTabs() {
    const b = nav.querySelector('[data-go="pakiet"]');
    if (b) b.hidden = !packages().length;
    nav.classList.toggle('nav--5', !!b && !b.hidden);
  }
  const dayFmt = (iso) => new Intl.DateTimeFormat('pl-PL', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Warsaw' }).format(new Date(iso));
  const monthFmt = (iso) => { const s = new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric', timeZone: 'Europe/Warsaw' }).format(new Date(iso)); return s.charAt(0).toUpperCase() + s.slice(1); };
  function ritualName(v) {
    if (v.kind === 'booksy' && Rules.pkgKind(v)) return 'Rytuał z pakietu';
    if (v.service && !/\d+\s*wizyt/i.test(v.service)) return cleanService(v.service);
    return v.kind === 'birthday' ? 'Rytuał urodzinowy' : Rules.pkgKind(v) ? 'Rytuał z pakietu' : 'Rytuał';
  }
  function ritualTags(v) {
    const k = Rules.pkgKind(v);
    if (v.package_kind_override === 'package_buy') return ' <span class="tag">pierwsza wizyta z pakietu</span>';
    if (v.kind === 'booksy' && k) return k === 'package_buy' ? ' <span class="tag">zakup pakietu</span>' : ' <span class="tag">z pakietu</span>';
    return (k === 'package_visit' ? ' <span class="tag">z pakietu</span>' : '')
      + (v.kind === 'voucher' ? ' <span class="tag">z vouchera</span>' : '')
      + (k === 'package_buy' ? ' <span class="tag">zakup pakietu</span>' : '')
      + (v.kind === 'birthday' ? ' <span class="tag tag--solid">urodziny −20%</span>' : v.discount ? ' <span class="tag tag--solid">−' + v.discount + '%</span>' : '');
  }
  function ritualRow(v) { return `<div class="list-row"><span>${esc(ritualName(v))}${ritualTags(v)}</span><span>${UI.fmtShort(v.created_at)}</span></div>`; }
  function pkgHead(p) {
    const n = p.used.length;
    if (!n && p.planned.length && p.buyPlannedAt) return `Pakiet ${p.size ? p.size + ' ' + UI.plural(p.size, 'rytuał', 'rytuały', 'rytuałów') : ''} · start ${UI.fmtShort(p.planned[0].at)}`;
    if (p.closed && !p.done) return `Wykorzystane: ${n} ${UI.plural(n, 'rytuał', 'rytuały', 'rytuałów')}`;
    return p.size ? `Wykorzystane ${n} z ${p.size}` + (p.done ? '' : ` · ${UI.plural(p.left, 'został', 'zostały', 'zostało')} ${p.left}`) : `Wykorzystane: ${n} ${UI.plural(n, 'rytuał', 'rytuały', 'rytuałów')}`;
  }
  const pkgWhen = (u) => u.start_at ? dayFmt(u.start_at) + ', ' + new Date(u.start_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) : dayFmt(u.day + 'T12:00:00');

  function renderRituals() {
    const list = Rules.rituals(allVisits || card.visits);
    let body;
    if (!list.length) body = '<section class="panel" style="gap:6px"><span class="strong">Tu pojawią się Twoje rytuały</span><span class="small">Po każdej wizycie zapiszę ją na Twojej karcie, a tutaj zobaczysz datę i rodzaj rytuału.</span></section>';
    else {
      const groups = [];
      list.forEach((v) => { const m = monthFmt(v.created_at); const g = groups[groups.length - 1]; if (g && g.m === m) g.items.push(v); else groups.push({ m, items: [v] }); });
      const first = list[list.length - 1];
      body = `<section class="panel" style="gap:10px">
          <div class="row"><span class="small" style="font-size:14px">Odbyte rytuały</span><span class="strong gold">${list.length}</span></div>
          <div class="row"><span class="small" style="font-size:14px">Pierwszy na karcie</span><span class="strong">${esc(UI.fmtDate(first.created_at))}</span></div>
        </section>
        ${groups.map((g) => `<section style="display:flex;flex-direction:column;gap:10px"><span class="eyebrow">${esc(g.m)}</span><div class="panel panel--tight">${g.items.map((v) => `<div class="list-row"><span>${esc(ritualName(v))}${ritualTags(v)}</span><span style="text-align:right">${esc(dayFmt(v.created_at))}</span></div>`).join('')}</div></section>`).join('')}`;
    }
    main.innerHTML = `
      <h1>Moje rytuały</h1>
      ${body}
      <p class="small center">Widzisz tu rytuały zapisane na Twojej karcie w aplikacji.${allVisits ? '' : ' Teraz pokazuję tylko ostatnie wizyty.'}</p>
      <button class="btn btn--gold" data-book>Umów kolejny rytuał</button>`;
    bookBtn();
  }

  function renderPackage() {
    const list = packages();
    const one = (p, i) => {
      const n = p.used.length;
      const pl = p.planned || [];
      const active = i === 0 && !p.closed && (!p.done || pl.length);
      const grid = p.size ? `<div class="pkg-grid">${Array.from({ length: p.size }, (_, k) => `<span class="pkg-dot${k < n ? ' pkg-dot--on' : ''}">${k + 1}</span>`).join('')}</div>` : '';
      const usedName = (u) => (u.service && !/\d+\s*wizyt/i.test(u.service) && !Rules.pkgFromService(u.service) ? cleanService(u.service) : 'Rytuał z pakietu');
      return `<section class="panel${active ? ' panel--gold' : ''}" style="gap:12px" aria-label="Pakiet">
        <div class="row"><span class="eyebrow eyebrow--gold">${p.done && !pl.length ? 'Pakiet wykorzystany' : active ? 'Twój pakiet' : 'Wcześniejszy pakiet'}</span>${p.size && !(p.closed && !p.done) ? `<span class="strong">${n} / ${p.size}</span>` : ''}</div>
        ${p.service ? `<span class="strong" style="font-size:17px">${esc(cleanService(p.service))}</span>` : ''}
        ${p.boughtAt ? `<span class="small">${p.manualStart ? 'Pierwsza wizyta' : 'Kupiony'} ${esc(UI.fmtDate(p.boughtAt))}</span>` : p.buyPlannedAt ? `<span class="small">Zakup pakietu przy pierwszej wizycie: ${esc(UI.fmtDate(p.buyPlannedAt))}</span>` : ''}
        ${p.closed && !p.done ? '' : grid}
        <span class="strong gold">${esc(pkgHead(p))}</span>
        ${n ? `<div class="panel panel--tight" style="background:none;border:none;padding:0">${p.used.map((u, k) => `<div class="list-row"><span>${k + 1}. ${esc(usedName(u))}</span><span style="text-align:right">${esc(dayFmt(u.at))}</span></div>`).join('')}</div>` : pl.length ? '' : '<span class="small">Nie było jeszcze wizyty z tego pakietu.</span>'}
        ${pl.length ? `<span class="eyebrow">${pl.length > 1 ? 'Umówione wizyty z pakietu' : 'Umówiona wizyta z pakietu'}</span><div class="panel panel--tight" style="background:none;border:none;padding:0">${pl.map((u, k) => `<div class="list-row"><span>${n + k + 1}. ${k === 0 && p.buyPlannedAt && !n ? 'Zakup pakietu i rytuał' : 'Rytuał z pakietu'}</span><span class="strong gold" style="text-align:right">${esc(pkgWhen(u))}</span></div>`).join('')}</div>` : ''}
        ${p.size ? '' : '<span class="small">Liczbę rytuałów w pakiecie dopiszę przy najbliższej wizycie.</span>'}
      </section>`;
    };
    main.innerHTML = `
      <h1>Mój pakiet</h1>
      ${list.length ? list.map(one).join('') : '<section class="panel"><span class="strong">Nie masz teraz pakietu</span></section>'}
      <p class="small center">Wizyty z pakietu nie dają pieczątek, bo pakiet ma już cenę promocyjną. Pieczątkę dostajesz za zakup pakietu.</p>
      <button class="btn btn--gold" data-book>Umów kolejny rytuał</button>`;
    bookBtn();
  }

  // Zgoda na SMS i oferty: pytam raz na karcie (dla kart założonych przed formularzem ze zgodą), zmiana na dole karty.
  const consentAsked = () => { try { return localStorage.getItem(CONSENT_KEY) === '1'; } catch (e) { return false; } };
  function loadConsent() {
    if (myConsent !== null || !CardStore.get()) return;
    Api.myConsent(CardStore.get()).then((ok) => { myConsent = !!ok; if (screen === 'card' || screen === 'promo') render(); }).catch(() => {});
  }
  function loadReview() {
    if (myReview !== null || !CardStore.get()) return;
    Api.myReview(CardStore.get()).then((r) => { myReview = r || { done: false, clicked: false, stamp: false }; if (screen === 'card') render(); }).catch(() => {});
  }
  async function answerConsent(ok) {
    try { localStorage.setItem(CONSENT_KEY, '1'); } catch (e) { /* ignore */ }
    try { myConsent = await Api.setMyConsent(CardStore.get(), ok); if (ok) UI.toast('Dziękuję! Zgoda zapisana.'); }
    catch (e) { UI.toast('Nie udało się zapisać. Spróbuj za chwilę.'); }
    render();
  }
  function base64ToBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  }

  // ---------- urodziny ----------
  function renderBday() {
    const y = Rules.todayPL().y;
    const has = card.bday_day && card.bday_month;
    const date = UI.fmtBday(card.bday_day, card.bday_month);
    let status, body;
    if (!has) {
      status = 'Brak daty';
      body = '<p class="lead">Nie mam jeszcze Twojej daty urodzin. Podaj ją przy najbliższej wizycie, a dopiszę ją do karty.</p>';
    } else if (card.bday_today && card.birthday_used_year !== y) {
      status = 'Dziś!';
      body = '<p class="lead">Wszystkiego najpiękniejszego! Dziś masz −20% na dowolny rytuał. Zarezerwuj wizytę na dziś i pokaż swój kod przy płatności.</p>';
    } else if (card.birthday_used_year === y) {
      status = 'Wykorzystany w tym roku';
      body = '<p class="lead">Mam nadzieję, że urodzinowy rytuał był wyjątkowy. Kolejny prezent czeka za rok.</p>';
    } else {
      const d = Rules.daysToBday(card.bday_day, card.bday_month);
      status = 'Za ' + d.days + ' ' + UI.plural(d.days, 'dzień', 'dni', 'dni');
      body = '<p class="lead">Zarezerwuj wizytę dokładnie na dzień urodzin. Przy wizycie pokaż swój kod, a rabat zostanie naliczony.</p>'
        + `<div class="hint">Nie ma wolnego terminu w dniu urodzin? Daj mi od razu znać: <a href="tel:${esc(CFG.PHONE.replace(/\s/g, ''))}">${esc(CFG.PHONE)}</a>. Ustalę z Tobą inną datę, żeby prezent Ci nie przepadł.</div>`;
    }
    main.innerHTML = `
      <h1>Prezent urodzinowy</h1>
      <section class="panel panel--gold bday-hero">
        <img src="img/mark.png" alt="">
        <span class="big">−20%</span>
        <span class="lead">na dowolny rytuał w dniu Twoich urodzin</span>
      </section>
      <section class="panel" style="gap:12px">
        <div class="row"><span class="small" style="font-size:14px">Twoje urodziny</span><span class="strong">${has ? esc(date) : '—'}</span></div>
        <div class="row"><span class="small" style="font-size:14px">Rabat ważny</span><span class="strong">${has ? 'tylko ' + esc(date) : 'w dniu urodzin'}</span></div>
        <div class="row"><span class="small" style="font-size:14px">Status</span><span class="strong gold">${esc(status)}</span></div>
      </section>
      ${body}
      <button class="btn btn--line" id="bdayBook">${has ? 'Umów wizytę na ' + esc(date) : 'Zapytaj o termin'}</button>
      <p class="small">Rabat urodzinowy nie łączy się z innymi promocjami ani z pakietami.</p>`;
    // umawianie przez aplikację: formularz od razu z dniem urodzin (jeśli mieści się w 60 dniach)
    $('#bdayBook').addEventListener('click', () => {
      reqDay = has ? (card.bday_today ? Rules.dayPL(0) : Rules.dayPL(Rules.daysToBday(card.bday_day, card.bday_month).days)) : null;
      retryOf = null; moveOf = null; go('req');
    });
  }

  // ---------- promocje ----------
  const PROMO_SEEN = 'tctd.promoSeen';
  let promos = null;       // aktualne promocje studia (null = jeszcze nie wczytane)
  const seenPromos = () => { try { return JSON.parse(localStorage.getItem(PROMO_SEEN) || '[]'); } catch (e) { return []; } };
  function promoDot() {
    const seen = seenPromos();
    $('#promoDot').hidden = !(promos || []).some((p) => !seen.includes(p.id));
  }
  function markPromosSeen() {
    if (!promos) return;
    try { localStorage.setItem(PROMO_SEEN, JSON.stringify(promos.map((p) => p.id))); } catch (e) { /* bez pamięci kropka zostaje */ }
    promoDot();
  }
  async function loadPromos() {
    try { promos = await Api.promotionsActive(); } catch (e) { return; }
    if (screen === 'promo') { markPromosSeen(); render(); } else promoDot();
  }
  function renderPromo() {
    loadConsent();
    const until = (d) => new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
    const list = promos === null ? '<div class="spinner"></div>' : promos.length
      ? promos.map((p) => `<section class="panel panel--gold" style="gap:8px">
          <span class="strong" style="font-size:17px">${esc(p.title)}</span>
          ${p.body ? `<span class="small" style="color:var(--text-2);white-space:pre-line">${esc(p.body)}</span>` : ''}
          ${p.valid_until ? `<span class="eyebrow eyebrow--gold">Ważna do ${esc(until(p.valid_until))}</span>` : ''}
        </section>`).join('')
      : '<section class="panel" style="gap:6px"><span class="strong">Teraz nie mam aktualnych promocji</span><span class="small">Zajrzyj tu później. Gdy pojawi się nowa, dam Ci znać powiadomieniem.</span></section>';
    main.innerHTML = `
      <h1>Promocje</h1>
      ${list}
      ${myConsent === false ? `<label class="check"><input type="checkbox" id="qConsent"> <span>${esc(CONSENT_TEXT)}</span></label>` : ''}`;
    const qc = $('#qConsent');
    if (qc) qc.addEventListener('change', () => answerConsent(qc.checked));
  }

  // wylogowanie: karta znika tylko z tego urządzenia, pieczątki zostają w studiu
  async function forgetCard() {
    if (!(await UI.ask('Wylogować z karty na tym urządzeniu? Pieczątki zostają zapisane w studiu. Kartę przywrócisz linkiem, o który poprosisz w studiu.', 'Wyloguj'))) return;
    try {
      const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
      const sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
    } catch (e) { /* bez powiadomień nic nie szkodzi */ }
    CardStore.clear();
    card = null;
    myConsent = null;
    clearInterval(poll);
    history.replaceState(null, '', location.pathname);
    renderJoin();
    window.scrollTo(0, 0);
    toast('Wylogowano z karty na tym urządzeniu.');
  }

  // ---------- odświeżanie (pieczątka pojawia się sama) ----------
  async function refresh() {
    if (!card || document.hidden) return;
    try {
      const fresh = await Api.getMyCard(CardStore.get());
      if (!fresh) return;
      loadPromos();
      const reqBefore = JSON.stringify(requests) + JSON.stringify(gaps);
      await Promise.all([loadRequests(), loadGaps()]);
      if (JSON.stringify(requests) + JSON.stringify(gaps) !== reqBefore && screen === 'card' && fresh.stamps === card.stamps) { card = fresh; return render(); }
      const before = card.stamps, bdayBefore = card.birthday_used_year, visitsBefore = (card.visits || []).length;
      const topBefore = ((card.visits || [])[0] || {}).created_at;
      card = fresh;
      if (((fresh.visits || [])[0] || {}).created_at !== topBefore) { await loadVisits(); if (fresh.stamps === before) render(); }
      if (fresh.stamps > before) {
        const n = fresh.stamps;
        const d = Rules.discountFor(n);
        const viaRef = (fresh.visits || [])[0] && fresh.visits[0].kind === 'referral';
        const viaGap = (fresh.visits || [])[0] && fresh.visits[0].kind === 'gap';
        if (viaGap) toast('Dodatkowa pieczątka za wolny termin! Dziękuję!', 'reward');
        else if (viaRef) toast('Koleżanka była na rytuale. Masz pieczątkę za polecenie! Dziękuję!', 'reward');
        else toast(d ? 'Pieczątka nr ' + n + '! Ten rytuał: −' + d + '%' : 'Nowa pieczątka! Masz już ' + n + ' / 10.', d ? 'reward' : '');
        screen = 'card';
        go('card');
        render(n);
      } else if (fresh.stamps !== before || fresh.birthday_used_year !== bdayBefore || (fresh.visits || []).length !== visitsBefore) {
        if (fresh.stamps < before && fresh.stamps === 0 && before === 10) toast('Zaczynasz nową kartę rytuałów!');
        render();
      }
    } catch (e) { /* cicho, spróbujemy później */ }
  }
  function setPolling(ms) { clearInterval(poll); poll = setInterval(refresh, ms); }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refresh();
    // powrót z Ustawień telefonu: zgoda mogła się zmienić, więc odnawiam subskrypcję i odświeżam ramkę
    if (!card || !pushSupported()) return;
    const was = pushOn;
    (Notification.permission === 'granted' ? subscribePush(true) : Promise.resolve()).then(checkPush).then(() => { if (pushOn !== was && screen === 'card') render(); });
  });
  window.addEventListener('storage', (e) => { if (Api.demo && e.key === 'tctd.demoDb') refresh(); });

  start();
})();
