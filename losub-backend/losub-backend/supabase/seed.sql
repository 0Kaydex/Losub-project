-- Optional starter plans. REPLACE every number with your real prices before using.
-- Prices are in kobo (100 kobo = 1 naira). solo = what one person pays alone, seat = what each member pays,
-- family = what Losub pays for the whole plan.
insert into public.plans (name, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo, default_seats, color) values
  ('Spotify Family',  'managed', 150000,  80000,  350000, 6, '#1DB954'),
  ('YouTube Premium', 'managed', 200000,  90000,  400000, 5, '#E53935'),
  ('CapCut Pro',      'login',   600000, 270000,  700000, 3, '#00A9C7'),
  ('Netflix',         'login',   500000, 150000,  500000, 4, '#B3121C');
