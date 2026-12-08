// Ustawienia aplikacji.
// Gdy SUPABASE_URL i SUPABASE_ANON_KEY są puste, aplikacja działa w TRYBIE DEMO:
// dane zapisują się tylko w tej przeglądarce (do testów).
window.APP_CONFIG = {
  SUPABASE_URL: 'https://pqvndgttgzaosjqjtxbg.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_Fs1pn9qjzVEHJjr9Qt8dEw_WicjPg3C',

  STUDIO_NAME: 'Twoje Ciało Twój Dobrostan',
  BOOKSY_URL: 'https://twojecialotwojdobrostan69.booksy.com/k',
  // Rezerwacje online (Wolne Okienko). Puste = kafelek ukryty.
  WOLNE_OKIENKO_URL: 'https://wolneokienko.com.pl/r/twoje-cialo',
  PHONE: '500 694 094',
  ADDRESS: 'ul. Zawierciańska 4/12, 32-310 Klucze',
  INSTAGRAM_URL: 'https://www.instagram.com/jrtwojecialo',
  FACEBOOK_URL: 'https://www.facebook.com/jrtwojecialo',
  WEBSITE_URL: 'https://twojecialotwojdobrostan.pl',
  VOUCHER_URL: 'https://twojecialotwojdobrostan.pl/voucher-na-masaz-klucze/',
  GOOGLE_REVIEW_URL: 'https://g.page/r/CQM4lNka6sVNEBM/review',
  // Klucz publiczny VAPID do powiadomień push. Puste = przycisk ukryty.
  PUSH_PUBLIC_KEY: 'BMmiIwyPch5Ffp9O9CYb81HmMhVIsFrMJ4HesZMXJ1btYHOWiaXBz70A_Ijez4BR457jvdwwgWUPTA68MbrX2TM',
  APP_URL: 'https://karta.twojecialotwojdobrostan.pl/',
  // Przycisk „Dodaj do Portfela Google” na Androidzie (funkcja portfel-google).
  // 'test' = tylko dla kart z listy niżej (zanim Google zatwierdzi kartę), true = dla wszystkich, false = ukryty.
  GOOGLE_WALLET: 'test',
  GOOGLE_WALLET_TEST_CARDS: [],
  // Nowe słowa na ekranie instrukcji („strona zapisana jako ikona, niczego nie pobierasz ze sklepu”) od tego dnia.
  // Pusty napis = stare słowa. Każdy wpis pomiaru zapisuje, którą wersję widziała klientka.
  INSTALL_NEW_WORDS_FROM: '2026-11-25',
  // Skąd wychodzą automatyczne SMS-y (tylko opisy w panelu; o samej wysyłce decyduje sekret SMS_PROVIDER w Supabase):
  // 'telefon' = z karty SIM telefonu studia (do 1530 znaków, z polskimi literami), 'smsplanet' = bramka SMSPLANET (do 459 znaków).
  SMS_VIA: 'telefon',

  // Rytuały do wyboru przy dodawaniu pieczątki
  SERVICES: [
    'Kobido UP®',
    'Master Kobido UP®',
    'SEIKAO®',
    'Ukojenie Dla Żuchwy i Twarzy',
    'Head SPA Premium',
    'Access Bars®',
    'Refleksologia Stóp Premium',
    'Masaż relaksacyjny 60 min',
    'Masaż relaksacyjny 90 min',
    'Masaż aromaterapeutyczny 60 min',
    'Masaż aromaterapeutyczny 90 min',
    'Masaż gorącą świecą',
    'Masaż głowy, karku i obręczy barkowej'
  ],
  // Vouchery: rytuał już opłacony (voucher ze sklepu z kodem albo papierowy). Nazwy pasują do usług
  // „VOUCHER …” w Wolnym Okienku i w Booksy, więc most rozpoznaje je sam. Czas jak rytuał bez vouchera.
  VOUCHERS: [
    'Voucher Kobido UP®',
    'Voucher Master Kobido UP®',
    'Voucher SEIKAO®',
    'Voucher Ukojenie Dla Żuchwy i Twarzy',
    'Voucher Head SPA Premium',
    'Voucher Refleksologia Stóp Premium',
    'Voucher Masaż relaksacyjny 60 min',
    'Voucher Masaż relaksacyjny 90 min',
    'Voucher Masaż relaksacyjno-aromaterapeutyczny 60 min',
    'Voucher Masaż relaksacyjno-aromaterapeutyczny 90 min',
    'Voucher Ciepło, które otula (masaż gorącą świecą)',
    'Voucher Odprężający masaż głowy, szyi i obręczy'
  ],
  // Nazwy usług pakietowych używane przez most z Wolnym Okienkiem.
  PACKAGE_VISIT_SERVICES: ['Wizyty PAKIETOWE Kobido UP- Rytuał Naturalnego Blasku'],
  // Sekcje list rytuałów w panelu (jak w Wolnym Okienku). Rytuał spoza sekcji trafia do „Pozostałe”.
  SERVICE_GROUPS: [
    { title: 'Twarz i naturalny lifting', items: ['Kobido UP®', 'Master Kobido UP®', 'SEIKAO®', 'Ukojenie Dla Żuchwy i Twarzy'] },
    { title: 'Rytuały holistyczne', items: ['Head SPA Premium', 'Access Bars®', 'Refleksologia Stóp Premium'] },
    { title: 'Ciało i relaks', items: ['Masaż relaksacyjny 60 min', 'Masaż relaksacyjny 90 min', 'Masaż aromaterapeutyczny 60 min',
      'Masaż aromaterapeutyczny 90 min', 'Masaż gorącą świecą', 'Masaż głowy, karku i obręczy barkowej'] }
  ]
};
