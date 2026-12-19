// Warstwa danych: Supabase (prawdziwa baza) albo tryb demo (localStorage).
(function () {
  const CFG = window.APP_CONFIG || {};
  const DEMO = !CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY;
  const TOKEN_KEY = 'tctd.cardToken';

  // ---------- wspólne zasady nagród ----------
  const Rules = {
    discountFor(n) { return n === 5 ? 15 : n === 10 ? 30 : 0; },
    todayPL() {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const get = (t) => +parts.find((p) => p.type === t).value;
      return { y: get('year'), m: get('month'), d: get('day') };
    },
    // dzień w Polsce jako 'RRRR-MM-DD' (0 = dziś, 1 = jutro)
    dayPL(offset) {
      const t = Rules.todayPL();
      return new Date(Date.UTC(t.y, t.m - 1, t.d + (offset || 0))).toISOString().slice(0, 10);
    },
    isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; },
    isBdayToday(day, month) {
      if (!day || !month) return false;
      const t = Rules.todayPL();
      if (month === 2 && day === 29 && !Rules.isLeap(t.y)) return t.m === 2 && t.d === 28;
      return t.m === month && t.d === day;
    },
    daysToBday(day, month) {
      if (!day || !month) return null;
      const t = Rules.todayPL();
      const today = Date.UTC(t.y, t.m - 1, t.d);
      let y = t.y;
      const at = (yy) => {
        const dd = month === 2 && day === 29 && !Rules.isLeap(yy) ? 28 : day;
        return Date.UTC(yy, month - 1, dd);
      };
      let next = at(y);
      if (next < today) next = at(++y);
      return { days: Math.round((next - today) / 86400000), year: y };
    }
  };

  // Rozpoznawanie pakietów po nazwie usługi z Booksy (2026-12-01, zaakceptowana lista nazw):
  //  „Kobido START — 3 wizyty”, „Kobido RYTUAŁ — 5 wizyt” (liczba + „wizyt”) = zakup pakietu i pierwszy rytuał z niego,
  //  „Pakiety …”, „WIZYTY Pakietowe …” = kolejna wizyta z pakietu. Inne nazwy = zwykły rytuał.
  Rules.pkgFromService = function (service) {
    const s = String(service || '');
    const m = s.match(/(\d+)\s*wizyt/i);
    if (m && +m[1] >= 2 && +m[1] <= 50) return { type: 'buy', size: +m[1] };
    if (/^\W*pakiet/i.test(s) || /wizyt\w*\s+pakietow/i.test(s)) return { type: 'visit' };
    return null;
  };
  // Wizyta z vouchera: usługa zaczyna się od „Voucher” (lista CFG.VOUCHERS, a z Booksy i Wolnego Okienka „VOUCHER …”).
  Rules.isVoucher = (service) => /^[^\p{L}\p{N}]*voucher/iu.test(String(service || ''));
  // „AB-12 cd” → „AB-12CD”; porównanie kodów tylko po literach i cyfrach (jak vouchery-wizyty.sql)
  Rules.voucherCode = (code) => String(code || '').replace(/\s+/g, '').toUpperCase();
  const voucherKey = (code) => Rules.voucherCode(code).replace(/[^A-Z0-9]/g, '');
  // Rodzaj wpisu do liczenia pakietu: wpisy zapisane w panelu zostają jak są (decyzja właścicielki),
  // a historia z Booksy (kind 'booksy') jest rozpoznawana po nazwie usługi. Pieczątek to nie zmienia.
  Rules.pkgKind = function (v) {
    if (!v) return null;
    if (v.package_kind_override) return v.package_kind_override === 'ordinary' ? null : v.package_kind_override;
    if (v.kind === 'package_buy' || v.kind === 'package_visit') return v.kind;
    if (v.kind === 'booksy') { const r = Rules.pkgFromService(v.service); return r ? (r.type === 'buy' ? 'package_buy' : 'package_visit') : null; }
    return null;
  };
  Rules.canCorrectVisitPackage = (v) => ['booksy', 'stamp', 'package_visit'].includes(v.kind)
    || (v.kind === 'package_buy' && !/\d+\s*wizyt/i.test(v.service || ''));

  // Pakiety z historii wizyt (od najnowszego). Zakup w sklepie ma liczbę w nazwie („5 wizyt”) i nie jest rytuałem.
  // Zakup zapisany w panelu przy wizycie („Zakup pakietu”) to już pierwszy rytuał z pakietu, tak samo wizyta z Booksy „… 3 wizyty”.
  // Kolejne „Wizyty z pakietu” trafiają do ostatnio kupionego pakietu.
  // planned (opcjonalnie): umówione wizyty z planu ({ day, start_at, service }); te o nazwie pakietowej z Booksy
  // dopisują się do pakietu jako „zaplanowane”, a „… 3 wizyty” w przyszłości otwiera nowy pakiet.
  Rules.packages = function (visits, planned) {
    const list = (visits || []).filter((v) => Rules.pkgKind(v))
      .slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const out = [];
    let cur = null;
    for (const v of list) {
      const t = new Date(v.created_at).getTime();
      const kind = Rules.pkgKind(v);
      if (kind === 'package_buy') {
        // TRANSFORMACJA ze sklepu = dwa wiersze naraz (2 pieczątki), to wciąż jeden pakiet
        const manualStart = v.package_kind_override === 'package_buy';
        if (!manualStart && v.kind === 'package_buy' && cur && !cur.manualStart && cur.boughtAt && cur.service === (v.service || '') && t - new Date(cur.boughtAt).getTime() < 10 * 60e3) {
          if (v.package_size) cur.size = v.package_size;
          continue;
        }
        const m = String(v.service || '').match(/(\d+)\s*wizyt/i);
        const fromShop = !manualStart && v.kind === 'package_buy' && !!m;
        const size = manualStart ? v.package_size_override : v.package_size || (m ? +m[1] : null);
        cur = { service: v.service || '', boughtAt: v.created_at, size, fromShop, fromBooksy: v.kind === 'booksy' && !manualStart, manualStart, used: [], planned: [] };
        if (!fromShop) cur.used.push({ at: v.created_at, service: v.service || '' });
        out.push(cur);
      } else {
        if (!cur) { cur = { service: '', boughtAt: null, size: null, fromShop: false, used: [], planned: [] }; out.push(cur); }
        cur.used.push({ at: v.created_at, service: v.service || '' });
      }
    }
    const plan = (planned || []).map((p) => ({ p, r: Rules.pkgFromService(p.service), at: p.start_at || (p.day + 'T12:00:00') }))
      .filter((x) => x.r).sort((a, b) => new Date(a.at) - new Date(b.at));
    for (const { p, r, at } of plan) {
      const free = cur && cur.size ? cur.size - cur.used.length - cur.planned.length : 1;
      if (r.type === 'buy' || !cur || free <= 0) {
        cur = { service: p.service || '', boughtAt: null, buyPlannedAt: r.type === 'buy' ? at : null, size: r.size || null, fromShop: false, used: [], planned: [] };
        out.push(cur);
      }
      cur.planned.push({ at, day: p.day, start_at: p.start_at || null, service: p.service || '', id: p.id });
    }
    out.forEach((p, i) => {
      p.left = p.size ? Math.max(0, p.size - p.used.length) : null;
      p.done = !!p.size && p.used.length >= p.size;
      // po nim zaczął się kolejny pakiet: traktuję go jako zamknięty (bez „zostało”)
      p.closed = i < out.length - 1;
    });
    return out.reverse();
  };
  // Rytuały odbyte w studiu (bez dodatkowych pieczątek za polecenie, wolny termin i opinię), od najnowszego.
  Rules.rituals = function (visits) {
    return (visits || []).filter((v) => !['referral', 'gap', 'review'].includes(v.kind) && !(v.kind === 'package_buy' && /\d+\s*wizyt/i.test(v.service || '')));
  };

  // Regulamin §6b: pakiet Kobido START lub RYTUAŁ = 1 pieczątka, TRANSFORMACJA = 2.
  // Ta sama reguła jest w funkcji sprzedaz-vouchera (tam decyduje ostatecznie).
  function stampsFor(name) {
    const n = String(name).toLowerCase();
    if (!n.includes('kobido') || !/\d+\s*wizyt/.test(n)) return 0;
    if (n.includes('transformacja')) return 2;
    if (n.includes('start') || n.includes('rytuał') || n.includes('rytual')) return 1;
    return 0;
  }
  const DEMO_VOUCHERS = [
    { id: 101, name: 'Kobido START — 3 wizyty', price: 540 },
    { id: 102, name: 'Kobido RYTUAŁ — 5 wizyt', price: 800 },
    { id: 103, name: 'Kobido TRANSFORMACJA — 10 wizyt', price: 1500 },
    { id: 104, name: 'Voucher Head SPA Premium', price: 250 },
    { id: 105, name: 'Voucher kwotowy 100 zł', price: 100 },
    { id: 106, name: 'Voucher kwotowy 200 zł', price: 200 }
  ];

  // Paragon za rytuał (pokaz). Prawdziwa lista i ceny są w WooCommerce, kategoria „Rytuały – paragon”.
  const DEMO_RITUALS = [
    ['Kobido UP®', 200], ['Master Kobido UP®', 280], ['Head SPA Premium', 350], ['Access Bars®', 150],
    ['Refleksologia Stóp Premium', 150], ['Masaż relaksacyjny 60 min', 150], ['Masaż relaksacyjny 90 min', 190],
    ['Masaż aromaterapeutyczny 60 min', 180], ['Masaż aromaterapeutyczny 90 min', 230], ['Masaż gorącą świecą', 190],
    ['Masaż głowy, karku i obręczy barkowej', 130], ['Ukojenie dla Żuchwy i Twarzy', 190]
  ].map(([name, price], i) => ({ id: 201 + i, name, price }))
    .concat([{ id: 299, name: 'Zadatek na poczet rezerwacji terminu', price: 0, deposit: true, max: 2000 },
      { id: 964, name: 'Voucher kwotowy – dowolna kwota', price: 0, voucher: true, max: 5000 }]);

  // ---------- TRYB DEMO ----------
  // Sprawdzanie wolnych godzin w trybie pokazowym (w bazie robi to prosby-konflikty.sql)
  const Slots = {
    hours: { 1: ['09:00', '19:00'], 2: ['09:00', '19:00'], 3: ['09:00', '19:00'], 4: ['09:00', '18:00'], 5: ['09:00', '18:00'] },
    brk: 30,
    dur: { 'Kobido UP®': 90, 'Master Kobido UP®': 120, 'Head SPA Premium': 90, 'Access Bars®': 75, 'Refleksologia Stóp Premium': 45,
      'Masaż relaksacyjny 60 min': 60, 'Masaż relaksacyjny 90 min': 90, 'Masaż aromaterapeutyczny 60 min': 60, 'Masaż aromaterapeutyczny 90 min': 90,
      'Masaż gorącą świecą': 60, 'Masaż głowy, karku i obręczy barkowej': 45, 'Ukojenie Dla Żuchwy i Twarzy': 60, 'SEIKAO®': 90 ,
      'Voucher Kobido UP®': 90, 'Voucher Master Kobido UP®': 120, 'Voucher SEIKAO®': 90, 'Voucher Ukojenie Dla Żuchwy i Twarzy': 60, 'Voucher Head SPA Premium': 90,
      'Voucher Refleksologia Stóp Premium': 45, 'Voucher Masaż relaksacyjny 60 min': 60, 'Voucher Masaż relaksacyjny 90 min': 90,
      'Voucher Masaż relaksacyjno-aromaterapeutyczny 60 min': 60, 'Voucher Masaż relaksacyjno-aromaterapeutyczny 90 min': 90,
      'Voucher Ciepło, które otula (masaż gorącą świecą)': 60, 'Voucher Odprężający masaż głowy, szyi i obręczy': 45 },
    minutes(s) { return s ? Slots.dur[s] || 60 : Math.max(...Object.values(Slots.dur)); },
    ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); },
    hm(d) { return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
    at(day, hm) { return new Date(day + 'T' + hm + ':00'); },
    // nieobecność studia nachodząca na [start, end) (jak absence_hit w dni-wolne.sql)
    absence(db, start, end) {
      const a = (db.absences || []).find((x) => {
        const from = Slots.at(x.day_from, x.time_from || '00:00');
        const to = x.time_to ? Slots.at(x.day_to, x.time_to) : new Date(+Slots.at(x.day_to, '00:00') + 864e5);
        return start < to && from < end;
      });
      return a ? 'Masz wtedy wolne' + (a.time_from ? ' (' + a.time_from + '–' + a.time_to + ')' : '') : null;
    },
    fullDay(db, day) { return (db.absences || []).some((x) => !x.time_from && x.day_from <= day && day <= x.day_to); },
    check(db, start, min, card) {
      const day = Slots.ymd(start), h = Slots.hours[start.getDay() || 7];
      if (!h) return 'Studio nieczynne tego dnia';
      const off = Slots.absence(db, start, new Date(+start + min * 6e4));
      if (off) return off;
      if (start < Date.now() + 2 * 36e5) return 'Za krótko przed wizytą';
      const end = new Date(+start + min * 6e4);
      if (start < Slots.at(day, h[0]) || end > Slots.at(day, h[1])) return 'Poza godzinami pracy (' + h[0] + '–' + h[1] + ')';
      const hit = (db.plan || []).filter((p) => p.day === day && p.status === 'planned' && p.start_at).filter((p) => {
        // ta sama klientka (dwa zabiegi po sobie): bez przerwy między jej wizytami (jak slot_conflict_card)
        const same = card && p.card_id === card;
        const brk = same ? 0 : p.break_min === undefined || p.break_min === null ? Slots.brk : p.break_min;
        const s = new Date(p.start_at), e = new Date(+s + (Slots.minutes(p.service) + brk) * 6e4);
        return s < new Date(+end + (same ? 0 : Slots.brk) * 6e4) && start < e;
      });
      if (!hit.length) return 'ok';
      return 'Nakłada się na: ' + hit.map((p) => { const c = db.cards.find((x) => x.id === p.card_id); return (c ? c.name : 'Klientka') + ' ' + Slots.hm(new Date(p.start_at)) + (p.service ? ' (' + p.service + ')' : ''); }).join(', ');
    },
    conflict(db, day, part, time, service) {
      const min = Slots.minutes(service);
      if (time) { const r = Slots.check(db, Slots.at(day, time), min); return r === 'ok' ? null : r; }
      const h = Slots.hours[new Date(day + 'T12:00:00').getDay() || 7];
      if (!h) return 'Studio nieczynne tego dnia';
      const from = { midday: '12:00', evening: '16:00' }[part] || h[0], to = { morning: '11:59', midday: '15:59' }[part] || h[1];
      for (let t = Slots.at(day, from > h[0] ? from : h[0]); Slots.hm(t) <= to; t = new Date(+t + 18e5)) if (Slots.check(db, t, min) === 'ok') return null;
      return 'Brak wolnej godziny ' + ({ morning: 'rano (do 12:00)', midday: 'w południe (12–16)', evening: 'po 16:00' }[part] || 'tego dnia') + ' tego dnia';
    },
    // wolne godziny najbliższe godzinie target
    free(db, target, min, n) {
      const found = [];
      const base = new Date(Math.max(+target, Date.now())); base.setHours(0, 0, 0, 0);
      for (let i = 0; i <= 21 && found.length < (n || 3) * 4; i++) {
        const d = new Date(+base); d.setDate(d.getDate() + i);
        const h = Slots.hours[d.getDay() || 7]; if (!h) continue;
        const day = Slots.ymd(d);
        for (let t = Slots.at(day, h[0]); +t + min * 6e4 <= +Slots.at(day, h[1]); t = new Date(+t + 18e5)) if (Slots.check(db, t, min) === 'ok') found.push(t);
      }
      return found.sort((x, y) => Math.abs(x - target) - Math.abs(y - target)).slice(0, n || 3).sort((x, y) => x - y).map((t) => t.toISOString());
    }
  };

  function demoApi() {
    const KEY = 'tctd.demoDb';
    const SESSION = 'tctd.demoSession';
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const rnd = (n, abc) => Array.from({ length: n }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
    const uid = () => 'id' + Date.now().toString(36) + rnd(6, 'abcdefghijklmnopqrstuvwxyz0123456789');

    function seed() {
      const t = Rules.todayPL();
      const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
      const mk = (name, phone, d, m, stamps, source, services) => ({
        id: uid(), code: rnd(6, alphabet), token: rnd(36, '0123456789abcdef'), name, phone,
        bday_day: d, bday_month: m, stamps, cards_completed: 0, birthday_used_year: null, source, note: null,
        created_at: daysAgo(120),
        visits: services.map((s, i) => ({ id: uid(), kind: 'stamp', service: s, discount: Rules.discountFor(stamps - i), created_at: daysAgo(14 + i * 21) }))
      });
      const db = {
        cards: [
          mk('Anna Kowalska', '600 100 200', 14, 11, 3, 'app', ['Masaż relaksacyjny', 'Kobido UP®', 'Masaż relaksacyjny']),
          mk('Marta Wiśniewska', '601 222 333', t.d, t.m, 9, 'app', ['Head SPA Premium', 'Access Bars®', 'Head SPA Premium']),
          mk('Karolina Nowak', null, 3, 5, 4, 'app', ['Kobido UP®', 'Kobido UP®']),
          mk('Halina Mazur', '602 444 555', 8, 3, 7, 'studio', ['Masaż gorącą świecą', 'Refleksologia Stóp Premium']),
          mk('Ewa Zielińska', null, 21, 7, 10, 'app', ['Master Kobido UP®'])
        ]
      };
      db.cards[0].email = 'anna.kowalska@example.com';
      db.cards.slice(0, 4).forEach((c) => { c.sms_ok = true; });
      const day = Rules.dayPL(0);
      db.plan = [
        { id: 1, card_id: db.cards[3].id, day, service: 'Masaż gorącą świecą', status: 'planned' },
        { id: 2, card_id: db.cards[1].id, day, service: 'Head SPA Premium', status: 'planned' },
        { id: 3, card_id: db.cards[2].id, day, service: 'Kobido UP®', status: 'planned' }
      ];
      db.requests = [
        { id: 1, card_id: db.cards[0].id, service: 'Head SPA Premium', pref_day: Rules.dayPL(3), pref_part: 'midday', pref_time: null, phone: '600 100 200',
          message: 'Mogę też w sobotę rano.', status: 'new', confirmed_at: null, reply: null, handled_at: null, created_at: daysAgo(0.05) }
      ];
      // wolne terminy (jak wolne-terminy.sql): jutro po południu odwołanie wysłane klientkom, zwykłe luki studio wysyła ręcznie
      const tm = Rules.dayPL(1), at = (hm) => new Date(tm + 'T' + hm + ':00').toISOString();
      db.plan.push(
        { id: 4, card_id: db.cards[3].id, day: tm, service: 'Masaż gorącą świecą', status: 'planned', start_at: at('09:00') },
        { id: 5, card_id: db.cards[1].id, day: tm, service: 'Head SPA Premium', status: 'planned', start_at: at('16:00') });
      db.gaps = [
        { id: 2, kind: 'cancel', day: tm, start_at: at('14:00'), end_at: at('15:30'), status: 'open', info: 'odwołała: Ewa Zielińska, Kobido UP®', push_n: 9, sms_n: 14, sent_at: daysAgo(0.02), created_at: daysAgo(0.03) }
      ];
      db.promotions = [
        { id: 1, title: 'Head SPA Premium −20% w listopadzie', body: 'Rytuał oczyszczania i masażu skóry głowy w niższej cenie. Zarezerwuj termin w Booksy albo zapytaj o termin w aplikacji.',
          valid_until: Rules.dayPL(30), pushed: 12, created_at: daysAgo(1) }
      ];
      // historia odwołań (jak historia-odwolan.sql): Halina 2× nieodbyta wizyta w tym roku, Piotr z Booksy 2 odwołania pod rząd
      const hal = db.cards[3];
      db.incidents = [
        { id: 1, card_id: hal.id, kind: 'late', at: daysAgo(64), source: 'booksy', service: 'Kobido UP®', note: null },
        { id: 2, card_id: hal.id, kind: 'noshow', at: daysAgo(19), source: 'panel', service: 'Masaż gorącą świecą', note: null },
        { id: 3, card_id: hal.id, kind: 'cancel', at: daysAgo(150), source: 'manual', service: null, note: 'SMS 2 dni wcześniej' }
      ];
      const inThree = new Date(Rules.dayPL(3) + 'T15:30:00').toISOString();
      db.risks = [
        { id: 1, card_id: hal.id, name: hal.name, phone: hal.phone, day: Rules.dayPL(3), visit_at: inThree, service: 'Kobido UP®', source: 'booksy', status: 'new',
          reasons: [{ rule: 'year', n: 2, list: [{ at: daysAgo(64), kind: 'late' }, { at: daysAgo(19), kind: 'noshow' }] }], created_at: daysAgo(0.01) },
        { id: 2, card_id: null, name: 'Piotr Zając', phone: '603 777 888', day: Rules.dayPL(5), visit_at: new Date(Rules.dayPL(5) + 'T10:00:00').toISOString(), service: 'Head SPA Premium', source: 'booksy', status: 'new',
          reasons: [{ rule: 'row', list: [{ at: daysAgo(40), kind: 'cancel' }, { at: daysAgo(12), kind: 'late' }] }], created_at: daysAgo(0.2) },
        { id: 3, card_id: db.cards[1].id, name: db.cards[1].name, phone: db.cards[1].phone, day: Rules.dayPL(0), visit_at: null, service: 'Head SPA Premium', source: 'plan', status: 'paid',
          reasons: [{ rule: 'row', list: [{ at: daysAgo(30), kind: 'late' }, { at: daysAgo(9), kind: 'late' }] }], created_at: daysAgo(4),
          sms_at: daysAgo(4), handled_at: daysAgo(3), deposit_amount: 175, deposit_paid_at: daysAgo(3) }
      ];
      return db;
    }
    function load() {
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) return JSON.parse(raw);
      } catch (e) { /* brak dostępu do pamięci */ }
      const db = seed();
      save(db);
      return db;
    }
    function save(db) { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* ignore */ } }
    function view(c) {
      const out = JSON.parse(JSON.stringify(c));
      out.visits = (out.visits || []).slice(0, 12);
      out.bday_today = Rules.isBdayToday(c.bday_day, c.bday_month);
      const all = load().cards;
      const ref = all.find((x) => x.id === c.referred_by);
      Object.assign(out, { ref_welcome: !!c.ref_welcome, bonus_stamps: c.bonus_stamps || 0, referred_by_name: ref ? ref.name : null,
        ref_count: all.filter((x) => x.referred_by === c.id).length, ref_rewarded: all.filter((x) => x.referred_by === c.id && x.ref_rewarded_at).length });
      out.upcoming = (load().plan || []).filter((p) => p.card_id === c.id && p.status === 'planned' && p.day >= Rules.dayPL(0))
        .sort((x, y) => (x.day + (x.start_at || '~')).localeCompare(y.day + (y.start_at || '~'))).slice(0, 3)
        .map((p) => ({ id: p.id, day: p.day, start_at: p.start_at || null, service: p.service, own: !p.booking_id, booksy: !!p.booking_id,
          moving: (load().requests || []).some((r) => r.move_of === p.id && ['new', 'suggested'].includes(r.status)) }));
      return out;
    }
    function mutate(id, fn) {
      const db = load();
      const c = db.cards.find((x) => x.id === id);
      if (!c) throw new Error('Nie znaleziono karty.');
      fn(c, db);
      save(db);
      return view(c);
    }
    // jak wyzwalacze w bazie (program-polecen.sql): −10% na pierwszy rytuał z polecenia, pieczątka dla polecającej
    function bonus(c) {
      while ((c.bonus_stamps || 0) > 0 && c.stamps < 10 && c.stamps !== 4 && c.stamps !== 9) {
        c.stamps += 1; c.bonus_stamps -= 1;
        c.visits.unshift({ kind: 'referral', service: null, discount: 0, created_at: new Date().toISOString() });
      }
    }
    // wolne terminy: godziny, od których zmieści się najkrótszy rytuał (45 min), i ile minut jest od nich wolnych
    const GAP_MIN = 45;
    function gapStarts(db, g) {
      const out = [];
      for (let t = new Date(g.start_at); +t + GAP_MIN * 6e4 <= +new Date(g.end_at); t = new Date(+t + 18e5)) {
        if (Slots.check(db, t, GAP_MIN) !== 'ok') continue;
        let m = GAP_MIN;
        while (+t + (m + 15) * 6e4 <= +new Date(g.end_at) && Slots.check(db, t, m + 15) === 'ok') m += 15;
        out.push({ at: t.toISOString(), max: m });
      }
      return out;
    }
    // wizyty z planu w czasie nieobecności (jak absence_clashes)
    function absenceClashes(db, a) {
      return (db.plan || []).filter((p) => p.status === 'planned' && p.day >= a.day_from && p.day <= a.day_to &&
        (!a.time_from || !p.start_at || Slots.absence({ absences: [a] }, new Date(p.start_at), new Date(+new Date(p.start_at) + 6e4))))
        .map((p) => { const c = db.cards.find((x) => x.id === p.card_id) || {}; return { day: p.day, start_at: p.start_at || null, service: p.service, name: c.name || p.guest_name || 'Klientka', booksy: !!p.booking_id }; });
    }
    // wolne okna dnia co 30 minut (jak gap_windows)
    function gapWindows(db, day) {
      const h = Slots.hours[new Date(day + 'T12:00:00').getDay() || 7], out = [];
      if (!h) return out;
      let cur = null;
      for (let t = Slots.at(day, h[0]); +t + GAP_MIN * 6e4 <= +Slots.at(day, h[1]); t = new Date(+t + 18e5)) {
        const s = gapStarts(db, { start_at: t.toISOString(), end_at: Slots.at(day, h[1]).toISOString() })[0];
        if (s && s.at === t.toISOString()) {
          const e = new Date(+t + s.max * 6e4).toISOString();
          if (!cur) cur = { start_at: t.toISOString(), end_at: e }; else if (e > cur.end_at) cur.end_at = e;
        } else if (cur) { out.push(cur); cur = null; }
      }
      if (cur) out.push(cur);
      return out;
    }
    // voucher przy wizycie albo prośbie (jak vouchery-wizyty.sql): kto już ma ten kod
    function demoVoucherTaken(db, code, skip) {
      const k = voucherKey(code);
      if (!k) return null;
      for (const v of db.vouchers || []) {
        if (v === skip || voucherKey(v.code) !== k) continue;
        const p = v.plan_id && (db.plan || []).find((x) => x.id === v.plan_id);
        const r = !v.plan_id && (db.requests || []).find((x) => x.id === v.request_id);
        if (p ? p.status === 'skipped' : !(r && ['new', 'suggested', 'confirmed'].includes(r.status))) continue;
        const c = db.cards.find((x) => x.id === (p ? p.card_id : r.card_id));
        const d = p ? p.start_at || p.day + 'T12:00:00' : r.pref_day + 'T12:00:00';
        return (c ? c.name : 'inna klientka') + ', ' + new Date(d).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' });
      }
      return null;
    }
    function demoVoucherAttach(db, where, code, paper) {
      db.vouchers = db.vouchers || [];
      const k = Rules.voucherCode(code) || null;
      let v = db.vouchers.find((x) => (where.plan_id ? x.plan_id === where.plan_id : x.request_id === where.request_id));
      if (!k && !paper) { if (v) db.vouchers = db.vouchers.filter((x) => x !== v); save(db); return null; }
      if (k) {
        if (!/^[A-Z0-9/_-]{3,40}$/.test(k)) throw new Error('Kod vouchera: same litery i cyfry (3–40 znaków).');
        const who = demoVoucherTaken(db, k, v);
        if (who) throw new Error('Ten kod vouchera jest już użyty: ' + who + '.');
      }
      if (!v) { v = Object.assign({ plan_id: null, request_id: null }, where); db.vouchers.push(v); }
      v.code = k; v.paper = !k;
      save(db);
      return { code: v.code, paper: v.paper };
    }
    // dodatkowa pieczątka po wizycie z wolnego terminu (jak wyzwalacz day_plan_gap_bonus)
    function gapBonus(db, c, p) {
      if (!p || !p.gap_offer_id || p.gap_bonus_at) return;
      p.gap_bonus_at = new Date().toISOString();
      if (c.stamps < 10 && c.stamps !== 4 && c.stamps !== 9) { c.stamps += 1; c.visits.unshift({ kind: 'gap', service: null, discount: 0, created_at: p.gap_bonus_at }); }
      else c.bonus_stamps = (c.bonus_stamps || 0) + 1;
    }
    function addVisit(db, c, v) {
      if (v.kind === 'stamp' && !v.discount && c.ref_welcome) { v.discount = 10; c.ref_welcome = false; }
      c.visits.unshift(v);
      if (c.referred_by && !c.ref_rewarded_at) {
        c.ref_rewarded_at = v.created_at;
        const r = db.cards.find((x) => x.id === c.referred_by);
        if (r) { r.bonus_stamps = (r.bonus_stamps || 0) + 1; bonus(r); }
      }
      bonus(c);
    }
    const isStaff = () => { try { return !!localStorage.getItem(SESSION); } catch (e) { return false; } };
    const guard = () => { if (!isStaff()) throw new Error('Brak dostępu.'); };
    const wait = (v) => new Promise((res) => setTimeout(() => res(v), 120));
    const run = (fn) => wait().then(fn);

    return {
      demo: true,
      registerCard: ({ name, phone, day, month, ref }) => run(() => {
        if (!name || name.trim().length < 2) throw new Error('Podaj imię i nazwisko.');
        const db = load();
        const r = ref ? db.cards.find((x) => x.code === String(ref).toUpperCase().trim()) : null;
        const p9 = (phone || '').replace(/\D/g, '').slice(-9);
        if (r && p9.length < 9) throw new Error('Podaj numer telefonu, aby dostać rabat −10% z polecenia.');
        if (r && db.cards.some((x) => (x.phone || '').replace(/\D/g, '').slice(-9) === p9)) throw new Error('Ten numer ma już kartę rytuałów. Rabat z polecenia jest dla nowych klientek. Zaloguj się kodem SMS, aby wrócić do swojej karty.');
        const c = { id: uid(), code: rnd(6, alphabet), token: rnd(36, '0123456789abcdef'), name: name.trim(), phone: phone || null,
          bday_day: day || null, bday_month: month || null, stamps: 0, cards_completed: 0, birthday_used_year: null,
          source: 'app', note: null, created_at: new Date().toISOString(), visits: [],
          referred_by: r ? r.id : null, ref_welcome: !!r, bonus_stamps: 0 };
        db.cards.push(c); save(db);
        return view(c);
      }),
      savePushSubscription: async () => null,
      myVisits: (token) => run(() => { const c = load().cards.find((x) => x.token === token); return c ? JSON.parse(JSON.stringify(c.visits || [])) : []; }),
      cardVisits: (id) => run(() => { guard(); const c = load().cards.find((x) => x.id === id); return c ? JSON.parse(JSON.stringify(c.visits || [])) : []; }),
      correctVisitPackage: (id, visitId, kind, size) => run(() => {
        guard();
        const db = load();
        const card = db.cards.find((c) => c.id === id);
        const visit = card && card.visits.find((v) => String(v.id) === String(visitId));
        if (!visit || !Rules.canCorrectVisitPackage(visit)) throw new Error('Tej wizyty nie można poprawić na tej karcie.');
        if (kind === 'package_buy' && (!Number.isInteger(size) || size < 2 || size > 50)) throw new Error('Podaj liczbę rytuałów od 2 do 50.');
        visit.package_kind_override = kind;
        visit.package_size_override = kind === 'package_buy' ? size : null;
        save(db);
        return card.visits;
      }),
      myPlanned: (token) => run(() => { const db = load(); const c = db.cards.find((x) => x.token === token); const t = Rules.dayPL(0); return c ? (db.plan || []).filter((p) => p.card_id === c.id && p.status === 'planned' && p.day >= t) : []; }),
      cardPlanned: (id) => run(() => { guard(); const t = Rules.dayPL(0); return (load().plan || []).filter((p) => p.card_id === id && p.status === 'planned' && p.day >= t); }),
      setPackageSize: (id, n) => run(() => { guard();
        if (!(n >= 1 && n <= 50)) throw new Error('Podaj liczbę rytuałów od 1 do 50.');
        const db = load(); const c = db.cards.find((x) => x.id === id);
        const v = c && (c.visits || []).find((x) => x.kind === 'package_buy');
        if (!v) throw new Error('Ta klientka nie ma zapisanego zakupu pakietu.');
        c.visits.forEach((x) => { if (x.kind === 'package_buy' && x.service === v.service && Math.abs(new Date(v.created_at) - new Date(x.created_at)) < 6e5) x.package_size = n; });
        save(db); return JSON.parse(JSON.stringify(c.visits));
      }),
      myConsent: (token) => run(() => { const c = load().cards.find((x) => x.token === token); return !!(c && c.sms_ok); }),
      setMyConsent: (token, ok) => run(() => { const db = load(); const c = db.cards.find((x) => x.token === token); if (c) { c.sms_ok = !!ok; save(db); } return !!ok; }),
      myReview: (token) => run(() => { const c = load().cards.find((x) => x.token === token); return { done: !!(c && c.review_done), clicked: !!(c && c.review_clicked) }; }),
      markMyReview: (token, what) => run(() => { const db = load(); const c = db.cards.find((x) => x.token === token); if (c) { if (what === 'done') c.review_done = true; else c.review_clicked = true; save(db); } return { done: !!(c && c.review_done), clicked: !!(c && c.review_clicked) }; }),
      notifyStamp: async () => null,
      googleWalletLink: async () => { throw new Error('W trybie demo Portfel Google nie działa.'); },
      saveStaffPush: async () => null,
      getMyCard: (token) => run(() => {
        const c = load().cards.find((x) => x.token === token);
        return c ? view(c) : null;
      }),
      referralInfo: (code) => run(() => { const c = load().cards.find((x) => x.code === String(code || '').toUpperCase().trim()); return c ? { name: c.name.split(/\s+/)[0] } : null; }),
      cardByLink: (code) => run(() => { const c = load().cards.find((x) => x.link_code === code); return c ? c.token : null; }),
      markAppOpen: (token, platform) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        if (c) { const now = new Date().toISOString(); c.app_opened_at = c.app_opened_at || now; c.app_seen_at = now; if (platform) c.app_platform = platform; save(db); }
      }),
      appStatus: () => run(() => {
        guard(); const m = {}; load().cards.forEach((c) => { if (c.app_opened_at) m[c.id] = { first: c.app_opened_at, last: c.app_seen_at, platform: c.app_platform || null }; }); return m;
      }),
      // pomiar instalacji (w demo tylko odpowiedzi z panelu i przykładowy lejek)
      logInstallEvent: async () => null,
      installReasonSet: (id, reason, note) => run(() => {
        guard(); const db = load(); db.installReasons = db.installReasons || {};
        if (!reason) { delete db.installReasons[id]; save(db); return null; }
        db.installReasons[id] = { reason, note: (note || '').trim().slice(0, 200) || null, at: new Date().toISOString() };
        save(db); return db.installReasons[id];
      }),
      installStats: () => run(() => {
        guard(); const db = load(); const cards = db.cards; const rm = db.installReasons || {};
        const by = (p) => cards.filter((c) => c.app_platform === p).length;
        const reasons = {}; Object.values(rm).forEach((r) => { reasons[r.reason] = (reasons[r.reason] || 0) + 1; });
        return {
          from: new Date(Date.now() - 7 * 864e5).toISOString(),
          funnel: [
            { platform: 'android', words: 'nowa', viewed: 9, in_app: 3, prompt: 5, accepted: 4, dismissed: 1 },
            { platform: 'iphone', words: 'nowa', viewed: 7, in_app: 2, prompt: 0, accepted: 0, dismissed: 0 }
          ],
          cards: { total: cards.length, app: cards.filter((c) => c.app_opened_at).length, android: by('android'), iphone: by('iphone'), other: by('inny'),
            unknown: cards.filter((c) => c.app_opened_at && !c.app_platform).length, new_app: 3, new_android: 2, new_iphone: 1 },
          no_app_seen: { android: 1, iphone: 2 },
          reasons,
          notes: Object.entries(rm).map(([id, r]) => ({ name: (cards.find((c) => c.id === id) || {}).name || '', ...r })).sort((a, b) => (a.at < b.at ? 1 : -1)),
          reason_map: rm
        };
      }),
      // pokaz logowania kodem SMS: kod to zawsze 123456
      smsLoginSend: (phone) => run(() => {
        if ((phone || '').replace(/\D/g, '').length < 9) throw new Error('Wpisz numer komórki, np. 600 000 000.');
        return { ok: true, demoCode: '123456' };
      }),
      smsLoginVerify: (phone, code) => run(() => {
        if (code !== '123456') throw new Error('Nieprawidłowy kod. W trybie pokazowym kod to 123456.');
        const p9 = (phone || '').replace(/\D/g, '').slice(-9);
        return load().cards.filter((c) => (c.phone || '').replace(/\D/g, '').slice(-9) === p9)
          .map((c) => ({ name: c.name, stamps: c.stamps, token: c.token }));
      }),
      // studio
      session: () => Promise.resolve(isStaff() ? { email: localStorage.getItem(SESSION) } : null),
      login: (email, password) => run(() => {
        if (password !== 'demo') throw new Error('W trybie demo hasło to: demo');
        localStorage.setItem(SESSION, email || 'studio@demo');
        return { email };
      }),
      logout: () => { try { localStorage.removeItem(SESSION); } catch (e) { /* ignore */ } return Promise.resolve(); },
      findCard: (code) => run(() => { guard(); const c = load().cards.find((x) => x.code === String(code).toUpperCase().trim()); return c ? view(c) : null; }),
      referralsList: () => run(() => {
        guard();
        const all = load().cards;
        return all.filter((f) => f.referred_by).map((f) => {
          const r = all.find((x) => x.id === f.referred_by) || {};
          return { id: f.id, name: f.name, created_at: f.created_at, ref_welcome: !!f.ref_welcome, ref_rewarded_at: f.ref_rewarded_at || null,
            referrer_id: r.id, referrer_name: r.name, referrer_stamps: r.stamps, referrer_bonus: r.bonus_stamps || 0 };
        }).sort((a, b) => b.created_at.localeCompare(a.created_at));
      }),
      getCard: (id) => run(() => { guard(); const c = load().cards.find((x) => x.id === id); return c ? view(c) : null; }),
      // jak attach_referral w polecenie-do-istniejacej-karty.sql
      setReferral: (cardId, refId) => run(() => {
        guard();
        const db = load();
        const c = db.cards.find((x) => x.id === cardId), r = db.cards.find((x) => x.id === refId);
        if (!c) throw new Error('Nie znaleziono karty.');
        if (!r || r.id === c.id) throw new Error('Wybierz inną klientkę jako polecającą.');
        if (c.referred_by) throw new Error('Ta karta ma już zapisane polecenie.');
        const n = (c.visits || []).filter((v) => ['stamp', 'package_buy', 'package_visit', 'voucher', 'birthday'].includes(v.kind)).length;
        if ((c.visits || []).some((v) => v.kind === 'booksy')) throw new Error('To stała klientka (była w studiu przed programem poleceń). Polecenie jest dla nowych klientek.');
        if (n > 1) throw new Error('Ta klientka ma już kilka wizyt w aplikacji. Polecenie liczy się tylko przed pierwszą wizytą albo zaraz po niej.');
        c.referred_by = r.id;
        let result = 'welcome';
        if (n === 0) c.ref_welcome = true;
        else { c.ref_welcome = false; c.ref_rewarded_at = new Date().toISOString(); r.bonus_stamps = (r.bonus_stamps || 0) + 1; bonus(r); result = 'rewarded'; }
        save(db);
        return { result, referrer_id: r.id, referrer_name: r.name, referrer_stamps: r.stamps, referrer_bonus: r.bonus_stamps || 0 };
      }),
      listCards: (q) => run(() => {
        guard();
        q = (q || '').trim().toLowerCase();
        const qd = q.replace(/\s/g, '');
        return load().cards
          .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.phone || '').replace(/\s/g, '').includes(qd) || c.code.toLowerCase() === q || (c.email || '').toLowerCase().includes(q))
          .map((c) => ({ ...view(c), visits: undefined }))
          .sort((a, b) => (b.bday_today - a.bday_today) || a.name.localeCompare(b.name, 'pl'));
      }),
      createStudioCard: ({ name, phone, email, day, month, stamps }) => run(() => {
        guard();
        if (!name || name.trim().length < 2) throw new Error('Podaj imię i nazwisko.');
        const db = load();
        const c = { id: uid(), code: rnd(6, alphabet), token: rnd(36, '0123456789abcdef'), name: name.trim(), phone: phone || null, email: email || null,
          bday_day: day || null, bday_month: month || null, stamps: Math.max(0, Math.min(9, stamps || 0)), cards_completed: 0,
          birthday_used_year: null, source: 'studio', note: null, created_at: new Date().toISOString(), visits: [] };
        db.cards.push(c); save(db);
        return view(c);
      }),
      updateCard: (id, f) => run(() => { guard(); return mutate(id, (c) => {
        if (!f.name || f.name.trim().length < 2) throw new Error('Podaj imię i nazwisko.');
        Object.assign(c, { name: f.name.trim(), phone: f.phone || null, email: f.email || null, bday_day: f.day || null, bday_month: f.month || null, note: f.note || null });
      }); }),
      recordVisit: (id, mode, service, planId) => run(() => { guard(); return mutate(id, (c, db) => {
        if (!['stamp', 'package_buy', 'package_visit', 'voucher'].includes(mode)) throw new Error('Nieznany rodzaj wizyty.');
        const p = planId ? (db.plan || []).find((x) => x.id === planId && x.card_id === id && x.status === 'planned') : null;
        if (planId && !p) throw new Error('Ta wizyta została już zapisana albo nie należy do tej karty.');
        let d = 0;
        if (mode !== 'package_visit') {
          if (c.stamps >= 10) throw new Error('Karta jest pełna. Rozpocznij nową kartę.');
          c.stamps += 1;
          if (mode !== 'voucher') d = Rules.discountFor(c.stamps);
        }
        addVisit(db, c, { kind: mode, service: service || p?.service || null, discount: d, voucher_stamp: mode === 'voucher', created_at: new Date().toISOString() });
        if (p) { p.status = mode; if (service) p.service = service; gapBonus(db, c, p); }
      }); }),
      removeStamp: (id) => run(() => { guard(); return mutate(id, (c) => {
        if (c.stamps <= 0) throw new Error('Na karcie nie ma pieczątek.');
        c.stamps -= 1;
        const i = c.visits.findIndex((v) => v.kind === 'stamp' || v.kind === 'package_buy' || (v.kind === 'voucher' && v.voucher_stamp));
        if (i >= 0 && c.visits[i].kind === 'voucher') c.visits[i].voucher_stamp = false;
        else if (i >= 0) c.visits.splice(i, 1);
      }); }),
      startNewCard: (id) => run(() => { guard(); return mutate(id, (c) => {
        if (c.stamps < 10) throw new Error('Nową kartę można rozpocząć dopiero po 10 pieczątkach.');
        c.stamps = 0; c.cards_completed += 1;
      }); }),
      useBirthday: (id, service, planId) => run(() => { guard(); return mutate(id, (c, db) => {
        const y = Rules.todayPL().y;
        if (!Rules.isBdayToday(c.bday_day, c.bday_month)) throw new Error('Rabat urodzinowy działa tylko w dniu urodzin.');
        if (c.birthday_used_year === y) throw new Error('Rabat urodzinowy został już wykorzystany w tym roku.');
        c.birthday_used_year = y;
        addVisit(db, c, { kind: 'birthday', service: service || null, discount: 20, created_at: new Date().toISOString() });
        if (planId) { const p = (db.plan || []).find((x) => x.id === planId); if (p) { p.status = 'birthday'; gapBonus(db, c, p); } }
      }); }),
      planList: (day) => run(() => {
        guard();
        const db = load();
        day = day || Rules.dayPL(0);
        return (db.plan || []).filter((p) => p.day === day).map((p) => {
          const c = db.cards.find((x) => x.id === p.card_id);
          return c ? { ...p, name: c.name, stamps: c.stamps, source: c.source, phone: c.phone, bday_today: Rules.isBdayToday(c.bday_day, c.bday_month), birthday_used_year: c.birthday_used_year } : null;
        }).filter(Boolean).sort((x, y) => (x.start_at || '~').localeCompare(y.start_at || '~'));
      }),
      planRange: (from, to) => run(() => {
        guard();
        const db = load();
        return (db.plan || []).filter((p) => p.day >= from && p.day <= to).map((p) => {
          const c = db.cards.find((x) => x.id === p.card_id);
          return c ? { ...p, name: c.name, stamps: c.stamps, source: c.source, phone: c.phone } : null;
        }).filter(Boolean).sort((x, y) => (x.day + (x.start_at || '~')).localeCompare(y.day + (y.start_at || '~')));
      }),
      planAdd: (cardId, service, day, time) => run(() => {
        guard();
        const db = load();
        day = day || Rules.dayPL(0);
        db.plan = db.plan || [];
        const st = time ? new Date(day + 'T' + time).toISOString() : null;
        // jak dwa-zabiegi-po-sobie.sql: drugi zabieg tego dnia tylko z inną godziną
        if (db.plan.some((p) => p.card_id === cardId && p.day === day && p.status === 'planned' && (!st || !p.start_at || p.start_at === st))) {
          throw new Error(st ? 'Ta klientka jest już w planie na ten dzień bez godziny albo o tej samej godzinie. Najpierw ustaw godzinę tamtej wizyty.' : 'Ta klientka jest już w planie na ten dzień. Podaj godzinę, żeby dodać drugi zabieg.');
        }
        db.plan.push({ id: Date.now(), card_id: cardId, day, service: service || null, status: 'planned', start_at: st });
        save(db);
      }),
      // wizyty z voucherem (jak vouchery-wizyty.sql)
      planAddVoucher: (cardId, service, day, time, code, paper) => run(() => {
        guard();
        if (!Rules.isVoucher(service)) throw new Error('Wybierz rytuał z sekcji „Vouchery”.');
        if (!Rules.voucherCode(code) && !paper) throw new Error('Wpisz kod vouchera albo zaznacz „Voucher papierowy”.');
        const db = load();
        const who = demoVoucherTaken(db, code, null);
        if (who) throw new Error('Ten kod vouchera jest już użyty: ' + who + '.');
        day = day || Rules.dayPL(0);
        db.plan = db.plan || [];
        const st = time ? new Date(day + 'T' + time).toISOString() : null;
        if (db.plan.some((p) => p.card_id === cardId && p.day === day && p.status === 'planned' && (!st || !p.start_at || p.start_at === st))) {
          throw new Error(st ? 'Ta klientka jest już w planie na ten dzień bez godziny albo o tej samej godzinie. Najpierw ustaw godzinę tamtej wizyty.' : 'Ta klientka jest już w planie na ten dzień. Podaj godzinę, żeby dodać drugi zabieg.');
        }
        const p = { id: Date.now(), card_id: cardId, day, service, status: 'planned', start_at: st };
        db.plan.push(p);
        return demoVoucherAttach(db, { plan_id: p.id }, code, paper);
      }),
      planSetVoucher: (planId, code, paper) => run(() => {
        guard(); const db = load();
        const p = (db.plan || []).find((x) => x.id === planId);
        if (!p) throw new Error('Nie znaleziono wizyty w planie.');
        if (!Rules.isVoucher(p.service) && (Rules.voucherCode(code) || paper)) throw new Error('Najpierw wybierz rytuał z sekcji „Vouchery”.');
        return demoVoucherAttach(db, { plan_id: planId }, code, paper);
      }),
      planVouchers: (from, to) => run(() => {
        guard(); const db = load(); const out = {};
        (db.vouchers || []).forEach((v) => { const p = v.plan_id && (db.plan || []).find((x) => x.id === v.plan_id); if (p && p.day >= from && p.day <= to) out[String(p.id)] = { code: v.code, paper: v.paper }; });
        return out;
      }),
      planVoucher: (planId) => run(() => { guard(); const v = (load().vouchers || []).find((x) => x.plan_id === planId); return v ? { code: v.code, paper: v.paper } : null; }),
      requestSetVoucher: (token, id, code, paper) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        const r = c && (db.requests || []).find((x) => x.id === id && x.card_id === c.id);
        if (!r) throw new Error('Nie znaleziono prośby.');
        if (!['new', 'suggested'].includes(r.status)) throw new Error('Ta prośba jest już załatwiona.');
        if (!Rules.isVoucher(r.service)) throw new Error('Wybierz voucher z listy „Mam voucher”.');
        return demoVoucherAttach(db, { request_id: id }, code, paper);
      }),
      planSetTime: (planId, time) => run(() => {
        guard();
        const db = load();
        const p = (db.plan || []).find((x) => x.id === planId);
        if (!p) throw new Error('Nie ma tej wizyty w planie.');
        if (p.booking_id) throw new Error('Godzinę wizyty z Booksy zmień w Booksy, plan zaktualizuje się sam.');
        p.start_at = time ? new Date(p.day + 'T' + time).toISOString() : null;
        save(db);
      }),
      planSet: (planId, status) => run(() => { guard(); const db = load(); const p = (db.plan || []).find((x) => x.id === planId); if (p) p.status = status; save(db); }),
      planRemove: (planId) => run(() => { guard(); const db = load(); db.plan = (db.plan || []).filter((x) => x.id !== planId); save(db); }),
      // zmiana wizyty w panelu (jak zmiana-wizyty.sql)
      planMove: (p, day, time, service, sms) => run(() => {
        guard();
        const db = load();
        const x = (db.plan || []).find((y) => y.id === p.id);
        if (!x) throw new Error('Tej wizyty już nie ma w planie. Odśwież panel.');
        if (x.booking_id) throw new Error('Wizytę z Booksy przesuń w Booksy, plan zaktualizuje się sam.');
        if (x.status !== 'planned') throw new Error('Ta wizyta jest już zapisana.');
        if (!day) throw new Error('Wybierz dzień.');
        if (day < Rules.dayPL(0)) throw new Error('Ten dzień już minął.');
        if (day > Rules.dayPL(30)) throw new Error('Plan można ułożyć najwyżej 30 dni naprzód.');
        if (day !== x.day && db.plan.some((y) => y.card_id === x.card_id && y.day === day && y.status === 'planned' && y.id !== x.id)) throw new Error('Ta klientka ma już wizytę w tym dniu.');
        x.day = day; x.start_at = time ? new Date(day + 'T' + time).toISOString() : null; if (service) x.service = service;
        save(db);
        const c = db.cards.find((y) => y.id === x.card_id);
        return { day, start_at: x.start_at, sms: !!(sms && c && c.phone) };
      }),
      planCancel: (planId, reason, sms) => run(() => {
        guard();
        const db = load();
        const x = (db.plan || []).find((y) => y.id === planId);
        if (!x) return { sms: false };
        if (x.status !== 'planned') throw new Error('Ta wizyta jest już zapisana, więc nie można jej usunąć z planu.');
        (db.requests || []).forEach((r) => { if (r.plan_id === x.id && r.status === 'confirmed') Object.assign(r, { status: 'cancelled', reply: 'Odwołana przez studio', handled_at: new Date().toISOString() }); });
        db.plan = db.plan.filter((y) => y !== x);
        // historia odwołań (jak wyzwalacz day_plan_incident)
        if (reason !== 'mistake' && x.card_id) {
          const at = x.start_at || new Date(x.day + 'T09:00:00').toISOString();
          const kind = reason === 'noshow' ? 'noshow' : new Date(at) - Date.now() < 864e5 ? 'late' : 'cancel';
          db.incidents = db.incidents || [];
          db.incidents.push({ id: Date.now(), card_id: x.card_id, kind, at, source: 'panel', service: x.service || null, note: null });
        }
        save(db);
        const c = db.cards.find((y) => y.id === x.card_id);
        return { sms: !!(sms && reason !== 'noshow' && c && c.phone) };
      }),
      // prośby o termin (jak prosby-o-termin.sql i prosby-konflikty.sql)
      requestCreate: (token, f) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        if (!c) throw new Error('Nie znaleziono karty.');
        if (String(f.phone || '').replace(/\D/g, '').length < 9) throw new Error('Podaj numer telefonu, żebym mogła oddzwonić.');
        if (!f.day || f.day < Rules.dayPL(0)) throw new Error('Wybierz dzień od dziś.');
        if (f.day > Rules.dayPL(60)) throw new Error('Termin możesz wybrać najwyżej 60 dni naprzód.');
        db.requests = db.requests || [];
        let attempt = 1;
        const prev = f.retryOf && db.requests.find((x) => x.id === f.retryOf && x.card_id === c.id && x.status === 'suggested');
        if (prev) { prev.status = 'cancelled'; prev.handled_at = new Date().toISOString(); attempt = 2; }
        const moveOf = f.moveOf || (prev && prev.move_of) || null;
        if (moveOf) {
          if (!(db.plan || []).some((p) => p.id === moveOf && p.card_id === c.id && p.status === 'planned')) throw new Error('Tej wizyty nie można już przełożyć w aplikacji. Zadzwoń do studia.');
          db.requests.filter((x) => x.move_of === moveOf && ['new', 'suggested'].includes(x.status)).forEach((x) => { x.status = 'cancelled'; x.handled_at = new Date().toISOString(); });
        }
        if (db.requests.filter((r) => r.card_id === c.id && ['new', 'suggested'].includes(r.status)).length >= 3) throw new Error('Masz już 3 prośby czekające na odpowiedź. Odezwę się wkrótce.');
        if (Slots.fullDay(db, f.day)) throw new Error('W tym dniu studio jest nieczynne. Wybierz proszę inny dzień.');
        const conflict = Slots.conflict(db, f.day, f.part || 'any', f.time || null, f.service || null);
        let status = 'new', suggestions = null;
        if (conflict && attempt === 1) {
          const s = Slots.free(db, new Date(f.day + 'T' + (f.time || { morning: '09:00', midday: '12:00', evening: '16:00' }[f.part] || '12:00')), Slots.minutes(f.service || null));
          if (s.length) { status = 'suggested'; suggestions = s; }
        }
        const r = { id: Date.now(), card_id: c.id, service: f.service || null, pref_day: f.day, pref_part: f.part || 'any', pref_time: f.time || null, phone: f.phone.trim(),
          message: (f.message || '').trim() || null, status, attempt, conflict, suggestions, move_of: moveOf, confirmed_at: null, reply: null, handled_at: null, created_at: new Date().toISOString() };
        db.requests.unshift(r); save(db); return r;
      }),
      requestPick: (token, id, start) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        const r = c && (db.requests || []).find((x) => x.id === id && x.card_id === c.id && x.status === 'suggested');
        if (!r) throw new Error('Ta propozycja jest już nieaktualna. Zapytaj o termin jeszcze raz.');
        const d = new Date(start);
        const res = Slots.check(db, d, Slots.minutes(r.service));
        Object.assign(r, { pref_day: Slots.ymd(d), pref_time: Slots.hm(d), pref_part: 'any', status: 'new', attempt: 2, suggestions: null,
          conflict: res === 'ok' ? null : 'Wybrana godzina zajęła się w międzyczasie. ' + res });
        save(db); return r;
      }),
      myRequests: (token) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        if (!c) return [];
        const now = Date.now();
        return (db.requests || []).filter((r) => r.card_id === c.id && (['new', 'suggested'].includes(r.status)
          || (r.status === 'confirmed' && new Date(r.confirmed_at) > now - 36e5)
          || (r.status === 'declined' && new Date(r.handled_at) > now - 7 * 864e5))).slice(0, 5);
      }),
      requestCancel: (token, id) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        const r = c && (db.requests || []).find((x) => x.id === id && x.card_id === c.id && ['new', 'suggested'].includes(x.status));
        if (!r) throw new Error('Tej prośby nie można już anulować. Zadzwoń do studia.');
        r.status = 'cancelled'; r.handled_at = new Date().toISOString(); save(db);
      }),
      visitCancel: (token, planId) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        const p = c && (db.plan || []).find((x) => x.id === planId && x.card_id === c.id && x.status === 'planned');
        if (!p) throw new Error('Tej wizyty już nie ma w planie. Odśwież kartę.');
        const now = new Date().toISOString();
        (db.requests || []).forEach((r) => {
          if (r.plan_id === p.id && r.status === 'confirmed') Object.assign(r, { status: 'cancelled', reply: 'Odwołana przez klientkę w aplikacji', handled_at: now });
          if (r.move_of === p.id && ['new', 'suggested'].includes(r.status)) Object.assign(r, { status: 'cancelled', handled_at: now });
        });
        db.plan = db.plan.filter((x) => x !== p); save(db);
      }),
      // wolne terminy (jak wolne-terminy.sql)
      myGapOffers: (token) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        if (!c) return [];
        return (db.gaps || []).filter((g) => g.status === 'open' && g.day >= Rules.dayPL(0))
          .map((g) => ({ id: g.id, kind: g.kind, day: g.day, start_at: g.start_at, end_at: g.end_at, starts: gapStarts(db, g), durations: Slots.dur, default_min: 60 }))
          .filter((g) => g.starts.length).sort((a, b) => a.start_at.localeCompare(b.start_at));
      }),
      gapTake: (token, offerId, start, service) => run(() => {
        const db = load(); const c = db.cards.find((x) => x.token === token);
        if (!c) throw new Error('Nie znaleziono karty.');
        const g = (db.gaps || []).find((x) => x.id === offerId);
        if (!g || g.status !== 'open') throw new Error('Ten termin jest już zajęty. Dziękuję, że chciałaś!');
        if (!service) throw new Error('Wybierz rytuał.');
        const m = Slots.minutes(service), t = new Date(start);
        if (t < new Date(g.start_at) || +t + m * 6e4 > +new Date(g.end_at)) throw new Error('Ten rytuał nie zmieści się w wolnym terminie. Wybierz krótszy albo inną godzinę.');
        if (Slots.check(db, t, m) !== 'ok') throw new Error('Ktoś właśnie zajął tę godzinę. Wybierz inną, jeśli jest.');
        const p = { id: Date.now(), card_id: c.id, day: g.day, service, start_at: t.toISOString(), status: 'planned', gap_offer_id: g.id };
        db.plan.push(p);
        db.requests = db.requests || [];
        db.requests.unshift({ id: Date.now() + 1, card_id: c.id, service, pref_day: g.day, pref_part: 'any', pref_time: Slots.hm(t), phone: c.phone || '', message: null,
          status: 'confirmed', confirmed_at: p.start_at, plan_id: p.id, reply: 'Wolny termin z oferty', handled_at: new Date().toISOString(), created_at: new Date().toISOString() });
        if (!gapStarts(db, g).length) g.status = 'closed';
        save(db);
        return { plan_id: p.id, day: g.day, start_at: p.start_at, service };
      }),
      // pokaz: ostrzeżenie o odrzuconych SMS-ach (po „Ukryj” znika)
      // pokaz: SMS-y z mojego telefonu
      gapSmsRecipients: (offerId) => run(() => {
        guard(); const db = load(); const g = (db.gaps || []).find((x) => String(x.id) === String(offerId));
        if (!g) throw new Error('Nie ma takiej oferty.');
        db.gapSmsDone = db.gapSmsDone || {};
        const done = db.gapSmsDone[g.id] || [];
        const t = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
        const windows = t(g.start_at) + '–' + t(g.end_at);
        const list = db.cards.filter((c) => c.phone && c.phone.replace(/\D/g, '').length >= 9).map((c) => ({ card_id: c.id, name: c.name, phone: c.phone, tel: '+48' + c.phone.replace(/\D/g, '').slice(-9), done: done.includes(c.id) }))
          .sort((x, y) => (x.done - y.done) || x.name.localeCompare(y.name));
        return { windows, list, msg: (g.kind === 'cancel' ? 'Zwolnil sie termin ' : 'Wolny termin ') + 'dzis: ' + windows.replace('–', '-') + '. Kto pierwszy, ten lepszy + dodatkowa pieczatka! karta.twojecialotwojdobrostan.pl lub 500694094' };
      }),
      gapSmsMark: (offerId, cardId) => run(() => { guard(); const db = load(); db.gapSmsDone = db.gapSmsDone || {}; (db.gapSmsDone[offerId] = db.gapSmsDone[offerId] || []).push(cardId); save(db); }),
      gapSmsAutoGet: () => run(() => { guard(); return load().gapSmsAuto !== false; }),
      gapSmsAutoSet: (on) => run(() => { guard(); const db = load(); db.gapSmsAuto = !!on; save(db); return !!on; }),
      reviewStampGet: () => run(() => { guard(); return load().reviewStamp !== false; }),
      reviewStampSet: (on) => run(() => { guard(); const db = load(); db.reviewStamp = !!on; save(db); return !!on; }),
      smsAlert: () => run(() => { guard(); const db = load(); return db.smsAlertHidden ? null : { n: 16, last_at: new Date(Date.now() - 6 * 3600e3).toISOString(), error: 'Brak środków na koncie' }; }),
      smsAlertDismiss: () => run(() => { guard(); const db = load(); db.smsAlertHidden = true; save(db); }),
      // historia odwołań i ostrzeżenia (jak historia-odwolan.sql)
      riskAlerts: () => run(() => {
        guard(); const db = load(); const from = Date.now() - 14 * 864e5; const yday = Rules.dayPL(-1);
        return (db.risks || []).filter((a) => a.status === 'new' || (a.status === 'sent' && a.day >= yday) || (a.status === 'paid' && !a.deposit_settled_at)
            || new Date(a.deposit_settled_at || a.handled_at) > from)
          .sort((a, b) => (b.status === 'new') - (a.status === 'new') || b.created_at.localeCompare(a.created_at))
          .map((a) => { const c = db.cards.find((x) => x.id === a.card_id); return Object.assign({}, a, { name: c ? c.name : a.name }); });
      }),
      riskAlertSms: (id, text) => run(() => {
        guard(); const db = load(); const a = (db.risks || []).find((x) => x.id === id);
        if (!a) throw new Error('Nie ma już tego ostrzeżenia. Odśwież panel.');
        if (a.sms_at) throw new Error('SMS do tej osoby już wyszedł.');
        const msg = String(text || '').trim();
        if (msg.length < 10) throw new Error('Wpisz treść SMS-a.');
        const max = CFG.SMS_VIA === 'telefon' ? 1530 : 459;
        if (msg.length > max) throw new Error('SMS jest za długi (najwyżej ' + max + ' znaków).');
        const now = new Date().toISOString();
        Object.assign(a, { status: a.status === 'paid' ? 'paid' : 'sent', sms_text: msg, sms_at: now, handled_at: a.handled_at || now }); save(db);
        return { phone: a.phone, demo: true };
      }),
      riskAlertSmsMark: (id) => run(() => {
        guard(); const db = load(); const a = (db.risks || []).find((x) => x.id === id);
        if (!a) throw new Error('Nie ma już tego ostrzeżenia. Odśwież panel.');
        const now = new Date().toISOString();
        if (a.status !== 'paid') Object.assign(a, { status: 'sent', handled_at: now });
        a.sms_at = a.sms_at || now; save(db);
      }),
      riskAlertDeposit: (id, amount) => run(() => {
        guard(); if (!(amount >= 1 && amount <= 2000)) throw new Error('Wpisz kwotę zadatku (od 1 do 2000 zł).');
        const db = load(); const a = (db.risks || []).find((x) => x.id === id);
        if (!a) throw new Error('Nie ma już tego ostrzeżenia. Odśwież panel.');
        const now = new Date().toISOString();
        Object.assign(a, { status: 'paid', deposit_amount: Math.round(amount * 100) / 100, deposit_paid_at: now, deposit_settled_at: null, handled_at: now }); save(db);
      }),
      riskAlertDepositUndo: (id) => run(() => {
        guard(); const db = load(); const a = (db.risks || []).find((x) => x.id === id);
        if (a && a.status === 'paid') Object.assign(a, { status: a.sms_at ? 'sent' : 'new', deposit_amount: null, deposit_paid_at: null, deposit_settled_at: null, handled_at: a.sms_at || null });
        save(db);
      }),
      riskAlertDepositSettle: (id) => run(() => {
        guard(); const db = load(); const a = (db.risks || []).find((x) => x.id === id);
        if (a && a.status === 'paid' && !a.deposit_settled_at) a.deposit_settled_at = new Date().toISOString();
        save(db);
      }),
      // jak deposits_plan w zadatek-wplacony.sql
      planBreaks: (from, to) => run(() => {
        guard();
        const plan = {};
        (load().plan || []).forEach((p) => { if (p.day >= from && p.day <= to && p.break_min !== undefined && p.break_min !== null) plan[String(p.id)] = p.break_min; });
        return { default: Slots.brk, plan };
      }),
      planSetBreak: (planId, min) => run(() => {
        guard();
        const db = load();
        const p = (db.plan || []).find((x) => String(x.id) === String(planId) && x.status === 'planned');
        if (!p) throw new Error('Nie ma tej wizyty w planie.');
        p.break_min = min === null || min === undefined ? null : min;
        save(db);
      }),
      depositsPlan: (from, to) => run(() => {
        guard(); const db = load(); const out = [];
        (db.risks || []).filter((a) => a.status === 'paid' && !a.deposit_settled_at).forEach((a) => {
          const since = [a.day, new Date(a.created_at).toLocaleDateString('en-CA', { timeZone: 'Europe/Warsaw' })].sort()[0];
          const ph = (v) => String(v || '').replace(/\D/g, '').slice(-9);
          const mine = (db.plan || []).filter((p) => p.day >= since && (p.card_id === a.card_id && a.card_id
            || (!a.card_id && ph(a.phone) && ph((db.cards.find((x) => x.id === p.card_id) || {}).phone) === ph(a.phone))));
          mine.sort((x, y) => (y.day === a.day) - (x.day === a.day) || (x.day + (x.start_at || '~')).localeCompare(y.day + (y.start_at || '~')));
          const p = mine[0];
          if (p && p.day >= from && p.day <= to) out.push({ plan_id: p.id, alert_id: a.id, amount: a.deposit_amount, paid_at: a.deposit_paid_at, service: a.service, day: p.day });
        });
        return out;
      }),
      riskAlertDismiss: (id) => run(() => { guard(); const db = load(); const a = (db.risks || []).find((x) => x.id === id); if (a && (a.status === 'new' || a.status === 'sent')) Object.assign(a, { status: 'dismissed', handled_at: new Date().toISOString() }); save(db); }),
      incidentsCard: (cardId) => run(() => {
        guard(); const db = load(); const y = Rules.todayPL().y;
        const list = (db.incidents || []).filter((i) => i.card_id === cardId).sort((a, b) => b.at.localeCompare(a.at));
        const bad = list.filter((i) => i.kind !== 'cancel' && new Date(i.at).getFullYear() === y);
        const c = db.cards.find((x) => x.id === cardId) || { visits: [] };
        const ev = list.map((i) => ({ at: i.at, x: true })).concat((c.visits || []).map((v) => ({ at: v.created_at, x: false })))
          .filter((e) => e.x || new Date(e.at) < new Date()).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 2);
        const risk = [];
        if (bad.length >= 2) risk.push({ rule: 'year', n: bad.length, list: bad.slice().reverse() });
        if (ev.length === 2 && ev[0].x && ev[1].x) risk.push({ rule: 'row', list: list.slice(0, 2).reverse() });
        return { list, risk: risk.length ? risk : null };
      }),
      incidentAdd: (cardId, day, kind, note) => run(() => {
        guard(); if (!day) throw new Error('Sprawdź datę wizyty.');
        const db = load(); db.incidents = db.incidents || [];
        db.incidents.push({ id: Date.now(), card_id: cardId, kind, at: new Date(day + 'T12:00:00').toISOString(), source: 'manual', service: null, note: (note || '').trim() || null });
        save(db);
      }),
      incidentDelete: (id) => run(() => { guard(); const db = load(); db.incidents = (db.incidents || []).filter((i) => i.id !== id); save(db); }),
      gapList: () => run(() => {
        guard(); const db = load();
        return (db.gaps || []).slice().sort((a, b) => (b.status === 'ask') - (a.status === 'ask') || b.day.localeCompare(a.day) || a.start_at.localeCompare(b.start_at))
          .map((g) => Object.assign({}, g, { taken: (db.plan || []).filter((p) => p.gap_offer_id === g.id).map((p) => {
            const c = db.cards.find((x) => x.id === p.card_id) || {};
            return { card_id: p.card_id, name: c.name, start_at: p.start_at, service: p.service, status: p.status, bonus: !!p.gap_bonus_at };
          }) }));
      }),
      gapDecide: (day, send) => run(() => {
        guard(); const db = load();
        const ask = (db.gaps || []).filter((g) => g.day === day && g.status === 'ask');
        if (!ask.length) throw new Error('Te terminy są już załatwione.');
        const n = send ? db.cards.filter((c) => c.sms_ok && !(db.plan || []).some((p) => p.card_id === c.id && p.day === day && p.status === 'planned')).length : 0;
        ask.forEach((g) => Object.assign(g, send ? { status: 'open', sent_at: new Date().toISOString(), push_n: n, sms_n: n } : { status: 'skipped' }));
        save(db);
        return { sent: n };
      }),
      // wolne godziny na dziś i kolejne dni (jak gap_forecast w wolne-terminy-recznie.sql)
      gapForecast: (days) => run(() => {
        guard(); const db = load(); const out = [];
        for (let i = 0; i <= (days || 5); i++) {
          const day = Rules.dayPL(i), h = Slots.hours[new Date(day + 'T12:00:00').getDay() || 7];
          const sent = (w) => (db.gaps || []).some((g) => (g.status === 'open' || g.status === 'pending') && g.day === day && g.start_at < w.end_at && w.start_at < g.end_at);
          const who = db.cards.filter((c) => c.sms_ok && !(db.plan || []).some((p) => p.card_id === c.id && p.day === day && p.status === 'planned'));
          const push = who.filter((c) => c.app_opened_at), sms = who.filter((c) => c.phone);
          out.push({ day, state: h ? 'open' : 'closed', hours: h || null, visits: (db.plan || []).filter((p) => p.day === day && p.status === 'planned').length,
            windows: h ? gapWindows(db, day).map((w) => Object.assign(w, { sent: sent(w) })) : [],
            push_n: push.length, sms_n: sms.length, any_n: who.filter((c) => c.app_opened_at || c.phone).length });
        }
        return out;
      }),
      gapSendNow: (day, windows, channel) => run(() => {
        guard(); const db = load();
        if (!['push', 'sms', 'both'].includes(channel)) throw new Error('Wybierz: push, SMS albo oba.');
        const pick = gapWindows(db, day).filter((w) => !windows || windows.some((x) => x.start_at < w.end_at && w.start_at < x.end_at))
          .filter((w) => !(db.gaps || []).some((g) => (g.status === 'open' || g.status === 'pending') && g.day === day && g.start_at < w.end_at && w.start_at < g.end_at));
        if (!pick.length) throw new Error('Te godziny są już zajęte albo oferta na nie już wyszła. Odśwież listę.');
        const who = db.cards.filter((c) => c.sms_ok && !(db.plan || []).some((p) => p.card_id === c.id && p.day === day && p.status === 'planned'));
        const push = channel !== 'sms' ? who.filter((c) => c.app_opened_at).length : 0, sms = channel !== 'push' ? who.filter((c) => c.phone).length : 0;
        const label = { push: 'push', sms: 'SMS', both: 'push i SMS' }[channel];
        db.gaps = db.gaps || [];
        pick.forEach((w) => db.gaps.push({ id: Date.now() + db.gaps.length, kind: 'daily', day, start_at: w.start_at, end_at: w.end_at, status: 'open',
          info: 'wysłane ręcznie: ' + label, push_n: push, sms_n: sms, sent_at: new Date().toISOString(), created_at: new Date().toISOString() }));
        save(db);
        return { sent: who.filter((c) => (channel !== 'sms' && c.app_opened_at) || (channel !== 'push' && c.phone)).length, push, sms };
      }),
      promotionsActive: () => run(() => (load().promotions || []).filter((p) => !p.valid_until || p.valid_until >= Rules.dayPL(0))
        .sort((a, b) => b.created_at.localeCompare(a.created_at)).map(({ id, title, body, valid_until }) => ({ id, title, body, valid_until }))),
      promotionsList: () => run(() => {
        guard();
        return (load().promotions || []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map((p) => Object.assign({}, p, { ended: !!p.valid_until && p.valid_until < Rules.dayPL(0) }));
      }),
      promotionAdd: ({ title, body, until, notify }) => run(() => {
        guard();
        if (!title || title.trim().length < 2) throw new Error('Wpisz nazwę promocji.');
        if (until && until < Rules.dayPL(0)) throw new Error('Data „ważna do” już minęła.');
        const db = load(); db.promotions = db.promotions || [];
        const pushed = notify ? db.cards.filter((c) => c.sms_ok).length : null;
        const p = { id: Date.now(), title: title.trim(), body: (body || '').trim() || null, valid_until: until || null, pushed, created_at: new Date().toISOString() };
        db.promotions.push(p); save(db);
        return { id: p.id, pushed };
      }),
      promotionRemove: (id) => run(() => { guard(); const db = load(); db.promotions = (db.promotions || []).filter((p) => p.id !== id); save(db); }),
      requestsList: () => run(() => {
        guard(); const db = load(); const from = Date.now() - 14 * 864e5;
        const open = (r) => ['new', 'suggested'].includes(r.status);
        return (db.requests || []).filter((r) => open(r) || (r.handled_at && new Date(r.handled_at) > from))
          .sort((a, b) => open(a) !== open(b) ? (open(a) ? -1 : 1) : open(a) ? (a.status === 'suggested') - (b.status === 'suggested') || a.created_at.localeCompare(b.created_at) : b.handled_at.localeCompare(a.handled_at))
          .map((r) => {
            const c = db.cards.find((x) => x.id === r.card_id) || {};
            const m = r.move_of && (db.plan || []).find((x) => x.id === r.move_of);
            const v = (db.vouchers || []).find((x) => x.request_id === r.id);
            return Object.assign({}, r, { name: c.name, stamps: c.stamps, card_phone: c.phone, move_from: m ? { day: m.day, start_at: m.start_at || null } : null, voucher: v ? { code: v.code, paper: v.paper } : null });
          });
      }),
      requestConfirm: (id, day, time, service) => run(() => {
        guard(); const db = load(); const r = (db.requests || []).find((x) => x.id === id);
        if (!r || !['new', 'suggested', 'declined'].includes(r.status)) throw new Error('Ta prośba jest już załatwiona.');
        if (!day || day < Rules.dayPL(0)) throw new Error('Wybierz dzień od dziś.');
        if (!time) throw new Error('Podaj godzinę wizyty.');
        const start = new Date(day + 'T' + time + ':00').toISOString();
        db.plan = db.plan || [];
        // przełożenie wizyty z Booksy / Wolnego Okienka: ta sama rezerwacja dostaje nowy termin (jak odwolaj-przeloz-booksy.sql)
        const bk = r.move_of && db.plan.find((x) => x.id === r.move_of && x.status === 'planned' && x.booking_id);
        if (bk) {
          Object.assign(bk, { day, start_at: start, service: service || r.service || bk.service });
          Object.assign(r, { status: 'confirmed', confirmed_at: start, plan_id: bk.id, service: bk.service, reply: null, suggestions: null, handled_at: new Date().toISOString() });
          save(db); return r;
        }
        const same = db.plan.filter((x) => x.card_id === r.card_id && x.day === day && x.status === 'planned' && !x.booking_id);
        let p = same.find((x) => x.id === r.move_of) || same[0];
        if (p) { p.start_at = start; p.service = service || r.service || p.service; }
        else { p = { id: Date.now(), card_id: r.card_id, day, service: service || r.service, start_at: start, status: 'planned' }; db.plan.push(p); }
        Object.assign(r, { status: 'confirmed', confirmed_at: start, plan_id: p.id, service: service || r.service, reply: null, suggestions: null, handled_at: new Date().toISOString() });
        // voucher z prośby przechodzi na wizytę (jak wyzwalacz booking_requests_voucher_to_plan)
        const rv = (db.vouchers || []).find((x) => x.request_id === r.id && !x.plan_id);
        if (rv && !(db.vouchers || []).some((x) => x.plan_id === p.id)) rv.plan_id = p.id;
        if (r.move_of && r.move_of !== p.id) {
          (db.requests || []).forEach((x) => { if (x.plan_id === r.move_of && x.status === 'confirmed') Object.assign(x, { status: 'cancelled', reply: 'Przełożona na nowy termin', handled_at: r.handled_at }); });
          db.plan = db.plan.filter((x) => !(x.id === r.move_of && x.status === 'planned' && !x.booking_id));
        }
        save(db); return r;
      }),
      requestDecline: (id, reply) => run(() => {
        guard(); const db = load(); const r = (db.requests || []).find((x) => x.id === id && ['new', 'suggested'].includes(x.status));
        if (!r) throw new Error('Ta prośba jest już załatwiona.');
        Object.assign(r, { status: 'declined', reply: (reply || '').trim() || null, suggestions: null, handled_at: new Date().toISOString() }); save(db);
      }),
      // dni wolne studia (jak dni-wolne.sql)
      closedDays: (token) => run(() => {
        const db = load(); if (!db.cards.some((x) => x.token === token)) return null;
        const days = [];
        for (let i = 0; i <= 60; i++) { const d = Rules.dayPL(i); if (Slots.fullDay(db, d)) days.push(d); }
        return { weekdays: [1, 2, 3, 4, 5, 6, 7].filter((i) => !Slots.hours[i]), days };
      }),
      absenceList: () => run(() => {
        guard(); const db = load();
        return (db.absences || []).filter((a) => a.day_to >= Rules.dayPL(0)).sort((a, b) => a.day_from.localeCompare(b.day_from))
          .map((a) => Object.assign({}, a, { clashes: absenceClashes(db, a) }));
      }),
      absenceAdd: (f) => run(() => {
        guard(); const db = load();
        const a = { id: Date.now(), day_from: f.from, day_to: f.to || f.from, time_from: f.timeFrom || null, time_to: f.timeTo || null, note: (f.note || '').trim() || null };
        if (!a.day_from) throw new Error('Wybierz dzień.');
        if (a.day_from < Rules.dayPL(0)) throw new Error('Wybierz dzień od dziś.');
        if (a.day_to < a.day_from) throw new Error('Dzień „do” jest przed dniem „od”.');
        if (!a.time_from !== !a.time_to) throw new Error('Podaj obie godziny albo żadnej (cały dzień).');
        if (a.time_from && a.day_to !== a.day_from) throw new Error('Godziny można podać tylko dla jednego dnia.');
        if (a.time_from && a.time_from >= a.time_to) throw new Error('Godzina „do” musi być po godzinie „od”.');
        db.absences = (db.absences || []).concat(a);
        (db.gaps || []).filter((g) => ['pending', 'ask', 'open'].includes(g.status) && Slots.absence({ absences: [a] }, new Date(g.start_at), new Date(Math.max(+new Date(g.end_at), +new Date(g.start_at) + 6e4))))
          .forEach((g) => { g.status = g.status === 'open' ? 'closed' : 'skipped'; g.info = (g.info ? g.info + ' · ' : '') + 'dzień wolny'; });
        save(db);
        return { id: a.id, clashes: absenceClashes(db, a) };
      }),
      absenceDelete: (id) => run(() => { guard(); const db = load(); db.absences = (db.absences || []).filter((a) => a.id !== id); save(db); }),
      slotConflict: (day, time, service, card) => run(() => {
        guard(); const res = Slots.check(load(), new Date(day + 'T' + time), Slots.minutes(service || null), card || null);
        return res === 'ok' || res === 'Za krótko przed wizytą' ? null : res;
      }),
      deleteCard: (id) => run(() => { guard(); const db = load(); db.cards = db.cards.filter((x) => x.id !== id); save(db); }),
      resetToken: (id) => run(() => { guard(); return mutate(id, (c) => { c.token = rnd(36, '0123456789abcdef'); }); }),
      transferStamps: (id, n) => run(() => { guard(); return mutate(id, (c) => {
        if (c.cards_completed || (c.visits || []).some((v) => v.kind !== 'booksy')) throw new Error('Pieczątki z papierowej karty można przenieść tylko przed pierwszą wizytą zapisaną w aplikacji.');
        c.stamps = Math.max(0, Math.min(9, n || 0));
      }); }),
      smsConsent: (id) => run(() => { guard(); const c = load().cards.find((x) => x.id === id); return !!(c && c.sms_ok); }),
      setSmsConsent: (id, ok) => run(() => { guard(); mutate(id, (c) => { c.sms_ok = !!ok; }); return !!ok; }),
      reviewDone: (id) => run(() => { guard(); const c = load().cards.find((x) => x.id === id); return !!(c && c.review_done); }),
      setReviewDone: (id, ok) => run(() => { guard(); mutate(id, (c) => { c.review_done = !!ok; }); return !!ok; }),
      reviewHistory: (id) => run(() => {
        guard();
        const c = load().cards.find((x) => x.id === id);
        const v = ((c && c.visits) || []).find((x) => x.service && !['referral', 'gap', 'review'].includes(x.kind));
        const svc = v ? v.service : null;
        return { requests: v ? [{ step: 1, visit_day: v.created_at.slice(0, 10), sent_at: v.created_at, push: true, sms: true, service: svc }] : [],
          clicked_at: c && c.review_clicked ? new Date().toISOString() : null, clicked_service: c && c.review_clicked ? svc : null,
          done_at: c && c.review_done ? new Date().toISOString() : null, stamp_at: null, done_service: c && c.review_done ? svc : null };
      }),
      // sprzedaż vouchera (pokaz: bez sklepu i bez drukarki)
      vouchersList: () => run(() => { guard(); return DEMO_VOUCHERS.map((v) => ({ ...v, stamps: stampsFor(v.name) })); }),
      sellVoucher: (p) => run(() => {
        guard();
        const v = DEMO_VOUCHERS.find((x) => x.id === p.product_id);
        if (!v) throw new Error('Wybierz voucher.');
        const db = load();
        db.sales = db.sales || [];
        const orderId = 1000 + db.sales.length + 1;
        const expected = p.card_id ? stampsFor(v.name) * p.qty : 0;
        const paid = p.payment !== 'blik';
        let added = 0, stampError = null, card = null;
        const c = p.card_id ? db.cards.find((x) => x.id === p.card_id) : null;
        for (let i = 0; i < expected && c && paid; i++) {
          if (c.stamps >= 10) { stampError = 'Karta jest pełna. Rozpocznij nową kartę.'; break; }
          c.stamps += 1;
          c.visits.unshift({ kind: 'package_buy', service: v.name, discount: Rules.discountFor(c.stamps), created_at: new Date().toISOString() });
          added++;
        }
        if (c) card = view(c);
        db.sales.unshift({ id: orderId, created_at: new Date().toISOString(), card_id: p.card_id || null, product_name: v.name, qty: p.qty, total: v.price * p.qty,
          payment: p.payment, buyer_name: p.name || null, order_id: orderId, order_number: String(orderId), receipt: paid ? 'queued' : 'pending', stamps_added: added });
        save(db);
        return { order_id: orderId, order_number: String(orderId), total: v.price * p.qty, paid,
          pay_url: paid ? null : 'https://twojecialotwojdobrostan.pl/zamowienie/zaplac/' + orderId + '/?pokaz=1',
          stamps_expected: expected, stamps_added: added, stamp_error: stampError, card };
      }),
      receiptStatus: (orderId) => run(() => {
        guard();
        const db = load();
        const s = (db.sales || []).find((x) => x.order_id === orderId);
        if (!s) throw new Error('Nie znaleziono zamówienia.');
        // pokaz: płatność BLIK „przychodzi” po 8 s
        const wait = s.payment === 'blik' ? 8 : 0;
        const age = (Date.now() - new Date(s.created_at)) / 1000 - wait;
        if (age < 0) return { order_number: s.order_number, total: s.total, paid: false, failed: false, receipt: 'waiting_payment' };
        s.receipt = age > 7 ? 'confirmed' : age > 3 ? 'sent' : 'queued';
        save(db);
        return { order_number: s.order_number, total: s.total, paid: true, failed: false, receipt: s.receipt };
      }),
      voucherSales: () => run(() => { guard(); return (load().sales || []).slice(0, 20); }),
      // paragon za rytuał (pokaz: bez sklepu i bez drukarki)
      ritualsList: () => run(() => { guard(); return DEMO_RITUALS.slice(); }),
      issueReceipt: (p) => run(() => {
        guard();
        const r = DEMO_RITUALS.find((x) => x.id === p.product_id);
        if (!r) throw new Error('Wybierz rytuał z listy.');
        if (r.deposit || r.voucher ? !(p.amount >= 1 && p.amount <= r.max) : !(p.amount >= 1 && p.amount <= r.price)) {
          throw new Error(r.voucher ? 'Voucher musi mieć od 1 zł do ' + r.max + ' zł.' : r.deposit ? 'Zadatek musi być od 1 zł do ' + r.max + ' zł.' : 'Kwota musi być od 1 zł do ceny rytuału (' + r.price + ' zł).');
        }
        const db = load();
        db.ritualReceipts = db.ritualReceipts || [];
        const prev = db.ritualReceipts.find((x) => x.ref === p.client_ref);
        if (prev) return Object.assign({ duplicate: true }, prev);
        const id = 2000 + db.ritualReceipts.length + 1;
        const row = { ref: p.client_ref, order_id: id, order_number: String(id), created_at: new Date().toISOString(), service: r.voucher ? 'Voucher kwotowy ' + p.amount + ' zł' : r.name, total: p.amount, deposit: !!r.deposit, voucher: !!r.voucher,
          payment: p.payment, name: p.name, email: p.email, receipt: 'queued' };
        db.ritualReceipts.unshift(row);
        save(db);
        return row;
      }),
      ritualReceiptStatus: (id) => run(() => {
        guard();
        const db = load();
        const s = (db.ritualReceipts || []).find((x) => x.order_id === id);
        if (!s) throw new Error('Nie ma takiego paragonu.');
        const age = (Date.now() - new Date(s.created_at)) / 1000;
        s.receipt = age > 7 ? 'confirmed' : age > 3 ? 'sent' : 'queued';
        save(db);
        return s;
      }),
      ritualReceipts: () => run(() => { guard(); return (load().ritualReceipts || []).slice(0, 20); }),
      // vouchery papierowe do odbioru (pokaz: dwa przykładowe zamówienia ze sklepu, bez SMS-ów)
      pickupOrders: () => run(() => {
        guard();
        const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
        return [
          { order_id: 3101, order_number: '3101', paid_at: ago(3), status: 'processing', first_name: 'Anna', name: 'Anna Kowalska', phone: '500 100 200',
            email: 'anna@example.com', note: 'Prezent dla mamy', items: [{ name: 'Voucher Head SPA Premium – Reset Zmysłów', qty: 1, codes: [] }, { name: 'Koperta świąteczna do vouchera', qty: 1, codes: [] }] },
          { order_id: 3098, order_number: '3098', paid_at: ago(26), status: 'processing', first_name: 'Tomasz', name: 'Tomasz Nowak', phone: '600 300 400',
            email: 'tomasz@example.com', note: '', items: [{ name: 'Voucher kwotowy - 200 zł', qty: 2, codes: [] }] },
          { order_id: 3090, order_number: '3090', paid_at: ago(80), status: 'completed', first_name: 'Ewa', name: 'Ewa Zielińska', phone: '',
            email: 'ewa@example.com', note: '', items: [{ name: 'Voucher Kobido UP® – Rytuał Naturalnego Blasku', qty: 1, codes: [] }] }
        ];
      }),
      pickupNote: (orderId, body) => run(() => { guard(); return { ok: true, email: !!body.email }; }),
      pickupsSent: () => run(() => { guard(); return (load().pickups || []).slice(); }),
      pickupSend: (p) => run(() => {
        guard();
        if (!['gotowy', 'skrzynka'].includes(p.mode)) throw new Error('Nieznany sposób odbioru.');
        if (String(p.sms || '').trim().length < 10) throw new Error('Brak treści wiadomości.');
        const db = load();
        db.pickups = (db.pickups || []).filter((x) => x.order_id !== p.order_id);
        const d = String(p.phone || '').replace(/\D/g, '');
        const sms = /^(48)?[1-9]\d{8}$/.test(d);
        const card = db.cards.find((c) => c.phone && String(c.phone).replace(/\D/g, '').slice(-9) === d.slice(-9));
        const prev = (load().pickups || []).find((x) => x.order_id === p.order_id);
        db.pickups.unshift({ order_id: p.order_id, order_number: p.order_number, buyer_name: p.name, phone: p.phone, mode: p.mode,
          sms, push: !!card, email: false, sends: prev ? prev.sends + 1 : 1, sent_at: new Date().toISOString() });
        save(db);
        return { sms, push: !!card, card: card ? card.id : null };
      }),
      pickupEmail: (orderId) => run(() => { guard(); const db = load(); const x = (db.pickups || []).find((y) => y.order_id === orderId); if (x) x.email = true; save(db); }),
      pickupsHidden: () => run(() => { guard(); return (load().pickupsHidden || []).slice(); }),
      pickupHide: (orderId, hide) => run(() => {
        guard();
        const db = load();
        db.pickupsHidden = (db.pickupsHidden || []).filter((x) => x !== orderId);
        if (hide !== false) db.pickupsHidden.push(orderId);
        save(db);
      }),
      boxCode: () => run(() => { guard(); return load().boxCode || '308'; }),
      boxCodeSet: (code) => run(() => {
        guard();
        const c = String(code || '').trim();
        if (!/^[0-9]{3,8}$/.test(c)) throw new Error('Kod do zamka: same cyfry, od 3 do 8.');
        const db = load(); db.boxCode = c; save(db); return c;
      }),
      // integracja Booksy (pokaz: przykładowy stan po podłączeniu skryptu)
      booksyStatus: () => run(() => {
        guard();
        const db = load();
        const b = db.booksy || { connected: false, gcal_mode: 'delete', import_state: 'none' };
        if (!b.connected) return { connected: false, gcal_mode: b.gcal_mode, import_state: 'none', processed: 0, errors: [], unrecognized: [], unassigned: [], upcoming: [], log: [] };
        const at = (d, h) => { const x = new Date(Rules.dayPL(d) + 'T00:00:00'); x.setHours(h); return x.toISOString(); };
        return Object.assign({
          connected: true, connected_at: b.connected_at, script_last_seen: new Date(Date.now() - 120000).toISOString(), gmail_ok: true, calendar_ok: true,
          last_ok_at: new Date(Date.now() - 120000).toISOString(), last_error: null, calendar_name: 'Twoje Ciało Twój Dobrostan | Wizyty',
          processed: 3, bookings: 3,
          errors: b.retried ? [] : [{ id: 3, service: 'Access Bars®', start: at(3, 12), error: 'Service unavailable', attempts: 2 }],
          unrecognized: [{ at: new Date(Date.now() - 86400000).toISOString(), kind: 'unknown', subject: 'Podsumowanie tygodnia w Booksy', result: 'unrecognized' }],
          unassigned: b.assigned ? [] : [{ id: 2, name: 'Maria Zielińska', service: 'Masaż gorącą świecą', start: at(1, 15), candidates: [] }],
          upcoming: [
            { id: 1, name: db.cards[0].name, service: 'Kobido UP®', start: at(1, 10), end: at(1, 11), gcal: 'synced', conflict: false, card: true },
            { id: 2, name: 'Maria Zielińska', service: 'Masaż gorącą świecą', start: at(1, 15), end: at(1, 16), gcal: 'synced', conflict: false, card: !!b.assigned },
            { id: 3, name: db.cards[1].name, service: 'Access Bars®', start: at(3, 12), end: at(3, 13), gcal: b.retried ? 'synced' : 'error', conflict: false, card: true }
          ],
          log: [{ at: new Date(Date.now() - 120000).toISOString(), level: 'info', message: 'Nowa rezerwacja zapisana.' }]
        }, b);
      }),
      booksyNewKey: () => run(() => { guard(); const db = load(); db.booksy = Object.assign(db.booksy || {}, { connected: true, connected_at: new Date().toISOString(), gcal_mode: (db.booksy || {}).gcal_mode || 'delete', import_state: 'none' }); save(db); return 'tctd_demo_' + Math.random().toString(16).slice(2, 18); }),
      booksyDisconnect: () => run(() => { guard(); const db = load(); db.booksy = Object.assign(db.booksy || {}, { connected: false }); save(db); }),
      booksyRequestSync: () => run(() => { guard(); }),
      booksyRetry: () => run(() => { guard(); const db = load(); db.booksy.retried = true; save(db); }),
      booksySetMode: (mode) => run(() => { guard(); const db = load(); db.booksy.gcal_mode = mode; save(db); }),
      booksyImport: (action) => run(() => {
        guard(); const db = load();
        db.booksy.import_state = action === 'preview' ? 'preview_ready' : action === 'apply' ? 'done' : 'none';
        db.booksy.import_preview = action === 'preview' ? { at: new Date().toISOString(), items: [
          { kind: 'new', name: 'Halina Mazur', service: 'Masaż gorącą świecą', start: new Date(Date.now() + 9 * 864e5).toISOString(), result: 'applied' },
          { kind: 'cancel', name: 'Ewa Zielińska', service: 'Kobido UP®', start: new Date(Date.now() + 4 * 864e5).toISOString(), result: 'applied' },
          { kind: 'new', name: 'Anna Kowalska', service: 'Kobido UP®', start: new Date(Date.now() - 5 * 864e5).toISOString(), result: 'past' }] } : null;
        save(db);
      }),
      booksyAssign: () => run(() => { guard(); const db = load(); db.booksy.assigned = true; save(db); }),
      resetDemo: () => { try { localStorage.removeItem(KEY); localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } }
    };
  }

  // ---------- SUPABASE ----------
  function supabaseApi() {
    const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'tctd.auth' }
    });
    const rpc = async (fn, args) => {
      const { data, error } = await sb.rpc(fn, args || {});
      if (error) {
        const msg = error.message || '';
        if (/fetch|network/i.test(msg)) throw new Error('Brak połączenia z internetem. Spróbuj ponownie.');
        throw new Error(msg.replace(/^.*?:\s*/, '') || 'Coś poszło nie tak.');
      }
      return data;
    };
    // funkcji jeszcze nie ma w bazie (nowy plik SQL nieuruchomiony)
    const noFn = (e) => /could not find the function|schema cache/i.test(e.message || '');
    const NEW_SQL = 'Ta zmiana zadziała po uruchomieniu w Supabase pliku zmiana-wizyty.sql.';
    const invoke = async (fn, body) => {
      const { data, error } = await sb.functions.invoke(fn, { body });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* bez treści */ }
        if (/fetch|network/i.test(msg)) msg = 'Brak połączenia z internetem. Spróbuj ponownie.';
        throw new Error(msg);
      }
      return data;
    };
    const sale = (body) => invoke('sprzedaz-vouchera', body);
    // Paragon za rytuał: fragment kodu w WordPressie (paragon-za-rytual.php).
    // Sklep sprawdza w Supabase, czy token należy do osoby z panelu, więc nie ma tu tajnego klucza.
    const PARAGON_API = CFG.PARAGON_API || 'https://twojecialotwojdobrostan.pl/wp-json/tctd/v1/paragon';
    // Vouchery papierowe do odbioru w studiu: fragment kodu w WordPressie (odbior-voucherow.php), ten sam sposób logowania.
    const ODBIOR_API = CFG.ODBIOR_API || PARAGON_API.replace(/\/paragon$/, '/odbiory');
    const paragon = (path, body) => shop(PARAGON_API, 'Paragon za rytuał', path, body);
    const odbior = (path, body) => shop(ODBIOR_API, 'Vouchery do odbioru', path, body);
    const shop = async (base, snippet, path, body) => {
      const { data } = await sb.auth.getSession();
      const token = data && data.session && data.session.access_token;
      if (!token) throw new Error('Zaloguj się ponownie w panelu.');
      let res;
      try {
        res = await fetch(base + path, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'X-TCTD-Staff': token, 'Content-Type': 'application/json' } : { 'X-TCTD-Staff': token },
          body: body ? JSON.stringify(body) : undefined
        });
      } catch (e) { throw new Error('Brak połączenia ze sklepem. Spróbuj ponownie.'); }
      const j = await res.json().catch(() => null);
      if (res.status === 404 && j && j.code === 'rest_no_route') throw new Error('W sklepie nie ma jeszcze fragmentu „' + snippet + '”.');
      if (!res.ok) throw new Error((j && j.message) || 'Sklep odpowiedział błędem ' + res.status + '.');
      return j;
    };
    return {
      demo: false,
      registerCard: ({ name, phone, day, month, ref }) => rpc('register_card', { p_name: name, p_phone: phone || null, p_day: day || null, p_month: month || null, p_ref: ref || null }),
      referralInfo: (code) => rpc('referral_info', { p_code: code }),
      getMyCard: (token) => rpc('get_my_card', { p_token: token }),
      // typ telefonu dochodzi po uruchomieniu pomiar-instalacji.sql; wcześniej baza zna tylko p_token
      markAppOpen: (token, platform) => rpc('mark_app_open', { p_token: token, p_platform: platform || null }).catch(() => rpc('mark_app_open', { p_token: token })),
      logInstallEvent: ({ device, platform, inApp, event, words, token }) => rpc('log_install_event', { p_device: device, p_platform: platform, p_in_app: !!inApp, p_event: event, p_words: words, p_token: token || null }),
      cardByLink: (code) => rpc('card_by_link', { p_code: code }),
      // logowanie do karty kodem SMS (funkcja kod-sms)
      smsLoginSend: (phone) => invoke('kod-sms', { action: 'send', phone }),
      smsLoginVerify: async (phone, code) => {
        const r = await invoke('kod-sms', { action: 'verify', phone, code });
        if (!r.ok) throw new Error(r.error || 'Nieprawidłowy kod.');
        return r.cards;
      },
      myVisits: (token) => rpc('my_visits', { p_token: token }),
      myPlanned: (token) => rpc('my_planned', { p_token: token }),
      cardPlanned: (id) => rpc('card_planned', { p_id: id }),
      cardVisits: (id) => rpc('card_visits', { p_id: id }),
      correctVisitPackage: (id, visitId, kind, size) => rpc('correct_visit_package', { p_card: id, p_visit: visitId, p_kind: kind, p_size: size }),
      setPackageSize: (id, n) => rpc('set_package_size', { p_id: id, p_size: n }),
      myConsent: (token) => rpc('my_consent', { p_token: token }),
      setMyConsent: (token, ok) => rpc('set_my_consent', { p_token: token, p_ok: !!ok }),
      myReview: (token) => rpc('my_review', { p_token: token }),
      markMyReview: (token, what) => rpc('mark_my_review', { p_token: token, p_what: what }),
      savePushSubscription: (token, sub) => rpc('save_push_subscription', { p_token: token, p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth }),
      saveStaffPush: (sub) => rpc('save_staff_push_subscription', { p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth }),
      googleWalletLink: async (token) => (await invoke('portfel-google', { action: 'link', token })).url,
      notifyStamp: async (cardId, stamps, reason) => {
        const { error } = await sb.functions.invoke('notify-stamp', { body: reason ? { card_id: cardId, stamps, reason } : { card_id: cardId, stamps } });
        if (error) throw new Error(error.message);
      },
      session: async () => {
        const { data } = await sb.auth.getSession();
        if (!data.session) return null;
        const { data: ok } = await sb.rpc('is_staff');
        if (!ok) return { email: data.session.user.email, notStaff: true };
        return { email: data.session.user.email };
      },
      login: async (email, password) => {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw new Error('Nieprawidłowy e-mail lub hasło.');
        return { email };
      },
      logout: () => sb.auth.signOut(),
      findCard: (code) => rpc('find_card', { p_code: code }),
      getCard: (id) => rpc('get_card', { p_id: id }),
      referralsList: () => rpc('referrals_list', {}),
      setReferral: (cardId, refId) => rpc('staff_set_referral', { p_card: cardId, p_ref: refId }),
      claimReferral: (token, code) => rpc('claim_referral', { p_token: token, p_code: code }),
      listCards: (q) => rpc('list_cards', { p_query: q || '' }),
      appStatus: () => rpc('cards_app_status', {}),
      installStats: () => rpc('install_stats', {}),
      installReasonSet: (id, reason, note) => rpc('install_reason_set', { p_card: id, p_reason: reason || null, p_note: note || null }),
      createStudioCard: ({ name, phone, email, day, month, stamps }) => rpc('create_studio_card', { p_name: name, p_phone: phone || null, p_day: day || null, p_month: month || null, p_stamps: stamps || 0, p_email: email || null }),
      updateCard: (id, f) => rpc('update_card', { p_id: id, p_name: f.name, p_phone: f.phone || null, p_day: f.day || null, p_month: f.month || null, p_note: f.note || null, p_email: f.email || '' }),
      recordVisit: (id, mode, service, planId) => rpc('record_visit', { p_id: id, p_mode: mode, p_service: service || null, p_plan_id: planId || null }),
      removeStamp: (id) => rpc('remove_stamp', { p_id: id }),
      startNewCard: (id) => rpc('start_new_card', { p_id: id }),
      useBirthday: (id, service, planId) => rpc('use_birthday', { p_id: id, p_service: service || null, p_plan_id: planId || null }),
      planList: (day) => rpc('plan_list', day ? { p_day: day } : {}),
      planRange: (from, to) => rpc('plan_range', { p_from: from, p_to: to }),
      planAdd: (cardId, service, day, time) => rpc('plan_add', Object.assign({ p_card: cardId, p_service: service || null, p_day: day || null }, time ? { p_time: time } : {})),
      planSetTime: (planId, time) => rpc('plan_set_time', { p_plan_id: planId, p_time: time || null }),
      // wizyty z voucherem (vouchery-wizyty.sql)
      planAddVoucher: (cardId, service, day, time, code, paper) => rpc('plan_add_voucher', Object.assign({ p_card: cardId, p_service: service, p_day: day || null, p_code: code || null, p_paper: !!paper }, time ? { p_time: time } : {}))
        .catch((e) => { throw noFn(e) ? new Error('Najpierw uruchom w Supabase plik vouchery-wizyty.sql.') : e; }),
      planSetVoucher: (planId, code, paper) => rpc('plan_set_voucher', { p_plan_id: planId, p_code: code || null, p_paper: !!paper })
        .catch((e) => { throw noFn(e) ? new Error('Najpierw uruchom w Supabase plik vouchery-wizyty.sql.') : e; }),
      planVouchers: async (from, to) => { try { return await rpc('plan_vouchers', { p_from: from, p_to: to }); } catch (e) { if (noFn(e)) return null; throw e; } },
      planVoucher: async (planId) => { try { return await rpc('plan_voucher', { p_plan_id: planId }); } catch (e) { if (noFn(e)) return null; throw e; } },
      requestSetVoucher: (token, id, code, paper) => rpc('request_set_voucher', { p_token: token, p_id: id, p_code: code || null, p_paper: !!paper }),
      planSet: (planId, status) => rpc('plan_set', { p_plan_id: planId, p_status: status }),
      planRemove: (planId) => rpc('plan_remove', { p_plan_id: planId }),
      // zmiana wizyty (zmiana-wizyty.sql); bez tego SQL działa tylko to, co było wcześniej
      planMove: async (p, day, time, service, sms) => {
        try { return await rpc('plan_move', { p_plan_id: p.id, p_day: day, p_time: time || null, p_service: service || null, p_sms: !!sms }); } catch (e) {
          if (!noFn(e)) throw e;
          if (day !== p.day || sms || (service && service !== p.service)) throw new Error(NEW_SQL);
          await rpc('plan_set_time', { p_plan_id: p.id, p_time: time || null });
          return { day, sms: false };
        }
      },
      planCancel: async (planId, reason, sms) => {
        try { return await rpc('plan_cancel', { p_plan_id: planId, p_reason: reason, p_sms: !!sms }); } catch (e) {
          if (!noFn(e)) throw e;
          if (sms || reason === 'mistake') throw new Error(NEW_SQL);
          await rpc('plan_remove', { p_plan_id: planId });
          return { sms: false };
        }
      },
      requestCreate: (token, f) => rpc('request_create', Object.assign({ p_token: token, p_service: f.service || null, p_day: f.day, p_part: f.part || 'any', p_time: f.time || null, p_phone: f.phone, p_message: f.message || null }, f.retryOf ? { p_retry_of: f.retryOf } : {}, f.moveOf ? { p_move_of: f.moveOf } : {})),
      visitCancel: (token, planId) => rpc('visit_cancel', { p_token: token, p_plan_id: planId }),
      requestPick: (token, id, start) => rpc('request_pick', { p_token: token, p_id: id, p_start: start }),
      // z kartą klientki: bez przerwy między jej dwoma zabiegami (dwa-zabiegi-po-sobie.sql); bez tego pliku jak dawniej
      slotConflict: async (day, time, service, card) => {
        if (card) {
          try { return await rpc('slot_conflict_card', { p_day: day, p_time: time, p_service: service || null, p_card: card }); } catch (e) { if (!noFn(e)) throw e; }
        }
        return rpc('slot_conflict', { p_day: day, p_time: time, p_service: service || null });
      },
      closedDays: (token) => rpc('closed_days', { p_token: token }),
      absenceList: () => rpc('absence_list', {}),
      absenceAdd: (f) => rpc('absence_add', { p_from: f.from, p_to: f.to || null, p_time_from: f.timeFrom || null, p_time_to: f.timeTo || null, p_note: f.note || null }),
      absenceDelete: (id) => rpc('absence_delete', { p_id: id }),
      myRequests: (token) => rpc('my_requests', { p_token: token }),
      requestCancel: (token, id) => rpc('request_cancel', { p_token: token, p_id: id }),
      myGapOffers: (token) => rpc('my_gap_offers', { p_token: token }),
      gapTake: (token, offerId, start, service) => rpc('gap_take', { p_token: token, p_offer: offerId, p_start: start, p_service: service }),
      gapList: () => rpc('gap_list', {}),
      smsAlert: () => rpc('sms_alert', {}),
      gapSmsRecipients: (offerId) => rpc('gap_sms_recipients', { p_offer: offerId }),
      gapSmsMark: (offerId, cardId) => rpc('gap_sms_mark', { p_offer: offerId, p_card: cardId }),
      gapSmsAutoGet: () => rpc('gap_sms_auto_get', {}),
      gapSmsAutoSet: (on) => rpc('gap_sms_auto_set', { p_on: !!on }),
      reviewStampGet: () => rpc('review_stamp_get', {}),
      reviewStampSet: (on) => rpc('review_stamp_set', { p_on: !!on }),
      smsAlertDismiss: () => rpc('sms_alert_dismiss', {}),
      // historia odwołań (historia-odwolan.sql); bez tego SQL panel działa jak dawniej
      riskAlerts: async () => { try { return await rpc('risk_alerts_list', {}); } catch (e) { if (noFn(e)) return []; throw e; } },
      riskAlertSms: (id, text) => rpc('risk_alert_sms', { p_id: id, p_text: text }),
      riskAlertDismiss: (id) => rpc('risk_alert_dismiss', { p_id: id }),
      // zadatek przy ostrzeżeniu (zadatek-wplacony.sql)
      riskAlertSmsMark: (id) => rpc('risk_alert_sms_mark', { p_id: id }),
      riskAlertDeposit: (id, amount) => rpc('risk_alert_deposit', { p_id: id, p_amount: amount }),
      riskAlertDepositUndo: (id) => rpc('risk_alert_deposit_undo', { p_id: id }),
      riskAlertDepositSettle: (id) => rpc('risk_alert_deposit_settle', { p_id: id }),
      depositsPlan: async (from, to) => { try { return await rpc('deposits_plan', { p_from: from, p_to: to }); } catch (e) { if (noFn(e)) return []; throw e; } },
      // przerwa po wizycie (skracanie-przerwy.sql); bez tego pliku przycisk się nie pokazuje
      planBreaks: async (from, to) => { try { return await rpc('plan_breaks', { p_from: from, p_to: to }); } catch (e) { if (noFn(e)) return null; throw e; } },
      // wizyty z Wolnego Okienka w planie (pelny-most.sql); bez tego pliku jak dawniej (tag Booksy, tylko usuwanie)
      planSources: async (from, to) => { try { return await rpc('plan_sources', { p_from: from, p_to: to }); } catch (e) { if (noFn(e)) return null; throw e; } },
      planWoDone: async () => { try { return await rpc('plan_wo_done', {}); } catch (e) { if (noFn(e)) return null; throw e; } },
      planWoDoneHide: (planId) => rpc('plan_wo_done_hide', { p_plan_id: planId }),
      planSetBreak: (planId, min) => rpc('plan_set_break', { p_plan_id: planId, p_min: min === null || min === undefined ? null : min }),
      incidentsCard: async (cardId) => { try { return await rpc('incidents_card', { p_card: cardId }); } catch (e) { if (noFn(e)) return null; throw e; } },
      incidentAdd: (cardId, day, kind, note) => rpc('incident_add', { p_card: cardId, p_day: day, p_kind: kind, p_note: note || null }),
      incidentDelete: (id) => rpc('incident_delete', { p_id: id }),
      gapDecide: (day, send) => rpc('gap_decide', { p_day: day, p_send: !!send }),
      gapForecast: (days) => rpc('gap_forecast', { p_days: days || 5 }),
      gapSendNow: (day, windows, channel) => rpc('gap_send_now', { p_day: day, p_windows: windows || null, p_channel: channel }),
      promotionsActive: () => rpc('promotions_active', {}),
      promotionsList: () => rpc('promotions_list', {}),
      promotionAdd: ({ title, body, until, notify }) => rpc('promotion_add', { p_title: title, p_body: body || null, p_until: until || null, p_notify: !!notify }),
      promotionRemove: (id) => rpc('promotion_remove', { p_id: id }),
      requestsList: () => rpc('requests_list', {}),
      requestConfirm: (id, day, time, service) => rpc('request_confirm', { p_id: id, p_day: day, p_time: time, p_service: service || null }),
      requestDecline: (id, reply) => rpc('request_decline', { p_id: id, p_reply: reply || null }),
      deleteCard: (id) => rpc('delete_card', { p_id: id }),
      resetToken: (id) => rpc('reset_token', { p_id: id }),
      transferStamps: (id, n) => rpc('transfer_paper_stamps', { p_id: id, p_stamps: n }),
      smsConsent: (id) => rpc('sms_consent_get', { p_id: id }),
      setSmsConsent: (id, ok) => rpc('sms_consent_set', { p_id: id, p_ok: !!ok }),
      reviewDone: (id) => rpc('review_get', { p_id: id }),
      setReviewDone: (id, ok) => rpc('review_set', { p_id: id, p_done: !!ok }),
      reviewHistory: (id) => rpc('review_history', { p_id: id }),
      // sprzedaż vouchera: przez funkcję sprzedaz-vouchera (sekret sklepu zostaje na serwerze)
      vouchersList: () => sale({ action: 'list' }).then((d) => d.vouchers),
      sellVoucher: (p) => sale({ action: 'sell', ...p }),
      receiptStatus: (orderId) => sale({ action: 'status', order_id: orderId }),
      ritualsList: () => paragon('/rytualy'),
      issueReceipt: (p) => paragon('', p),
      ritualReceiptStatus: (id) => paragon('/' + id),
      ritualReceipts: () => paragon('/historia'),
      // vouchery papierowe do odbioru w studiu (vouchery-odbior.sql + odbior-voucherow.php)
      pickupOrders: () => odbior(''),
      pickupNote: (orderId, body) => odbior('/' + orderId, body),
      pickupsSent: () => rpc('voucher_pickups_list', {}),
      pickupSend: (p) => rpc('voucher_pickup_send', { p_order: p.order_id, p_number: p.order_number || null, p_name: p.name || null,
        p_phone: p.phone || null, p_mode: p.mode, p_sms: p.sms, p_push_title: p.push_title || null, p_push_body: p.push_body || null }),
      pickupEmail: (orderId) => rpc('voucher_pickup_email', { p_order: orderId }),
      pickupsHidden: () => rpc('voucher_pickups_hidden', {}),
      pickupHide: (orderId, hide) => rpc('voucher_pickup_hide', { p_order: orderId, p_hide: hide !== false }),
      boxCode: () => rpc('voucher_box_code', {}),
      boxCodeSet: (code) => rpc('voucher_box_code_set', { p_code: code }),
      booksyStatus: () => rpc('booksy_status', {}),
      booksyNewKey: () => rpc('booksy_new_key', {}),
      booksyDisconnect: () => rpc('booksy_disconnect', {}),
      booksyRequestSync: () => rpc('booksy_request_sync', {}),
      booksyRetry: (id) => rpc('booksy_retry', { p_id: id || null }),
      booksySetMode: (mode) => rpc('booksy_set_mode', { p_mode: mode }),
      booksyImport: (action) => rpc('booksy_import', { p_action: action }),
      booksyAssign: (bookingId, cardId) => rpc('booksy_assign', { p_booking: bookingId, p_card: cardId || null }),
      voucherSales: async () => {
        const { data, error } = await sb.from('voucher_sales').select('*').order('created_at', { ascending: false }).limit(20);
        if (error) throw new Error(error.message);
        return data;
      }
    };
  }

  window.Rules = Rules;
  window.Api = DEMO ? demoApi() : supabaseApi();
  window.CardStore = {
    get() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } },
    set(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) { /* ignore */ } },
    clear() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } }
  };
})();
