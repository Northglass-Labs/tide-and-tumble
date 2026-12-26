# Australia's South Coast

2026-12-26. Tide & Tumble covers every beach on the New South Wales South Coast: 413 of them, from the Royal National
Park south of Sydney to Cape Howe on the Victorian border, the Jervis Bay Territory included.

## What is different, and what is not

NOAA has no tide stations in Australia, its buoys are not there, and the National Weather Service does not warn for it.
So an Australian beach differs in where its numbers come from. Everything after that is the same page, scene, chart,
table and picker as for a US beach.

| | US beach | Australian beach |
|---|---|---|
| Tides | NOAA CO-OPS's highs and lows, through the API | Worked out on the device from a gauge's tidal constants |
| Heights | Feet above MLLW | Metres above the lowest astronomical tide (LAT) |
| Surf, wind, water | NDBC buoys and NOAA gauges | NOAA's global models and satellite, for the sea offshore |
| UV index | One band for today, from the National Weather Service | Hour by hour, for a clear sky, from MET Norway |
| Warnings | National Weather Service | None: the page always says so, and links to those who have them |
| Requests per view | Three | One |
| Id | NOAA's station number | `au-` and the page's slug |

## Decisions

### A1. The tide is predicted from tidal constants, on the device

A tide is a sum of regular motions whose size and timing at a place are found from years of measurements: its tidal
constants. TICON-4 (Hart-Davis, Dettmering and Seitz, 2025, <https://doi.org/10.17882/109129>, CC BY 4.0) gives them for
the world's gauges, among them every one on this coast, from 16 to 65 years of the Bureau of Meteorology's sea level
records.
`scripts/australia-tides.mjs` takes six gauges' constants from it into `src/lib/australia-tides.json` (6 KB), and
`src/lib/australia-tides.ts` predicts from them with `@neaps/tide-predictor` (MIT, no dependencies, 12 KB compressed),
which the browser loads only for an Australian beach.

No request is made, so an Australian beach's tides cost the Worker nothing, cannot fail, and are right without a
connection.

**Whose data it is.** TICON-4 is CC BY 4.0. It is worked out from GESLA-4, an archive whose list of terms (read on
2026-12-26: <https://gesla787883612.wordpress.com/license/>, and section 2.3 of its paper,
<https://doi.org/10.5194/essd-2026-809>) marks the Bureau's records, which the Bureau supplied, "Research and
consultancy", which the paper explains as research and commercial purposes. It asks for permission only for three other
providers' records. The Bureau's own terms are given there as unspecified, so a stricter reader,
<https://opentideconstants.org/source-ticon-4/>, calls such constants open as published rather than open beyond question.
This app uses the published constants, never the records, and credits all three. It would be worth asking the dataset's
authors before Tide & Tumble ever charged for anything.

Not used: the Bureau of Meteorology's own predictions (its copyright, with no licence found that allows republishing
them, and its site refuses automated requests), and Open-Meteo (free for non-commercial use only).

**How good it is.** Checked on 2026-12-26:

- Against the sea level measured at Port Kembla over two weeks of December 2021 (University of Hawaii Sea Level Center):
  every high and low within half an hour, the level within 10 cm. `test/app/australia-tides.test.ts` holds it to that.
- Against the live gauges at Port Kembla and Eden for the two days before, with a heavy swell running: 6 to 8 cm.
- Against 351 highs and lows measured at Port Kembla in four parts of 2021, winter and both clock changes included: half
  within 3 minutes, nine in ten within 8, the worst 17.
- Against published tide tables for the days after this was written: 2 to 5 minutes out on average at Port Kembla,
  Bermagui, Eden and Batemans Bay, 12 at worst. For Jervis Bay two published tables disagree with each other by 40
  minutes; this one agrees with the one that matches the gauges on either side.

Published heights can differ from these by up to about 20 cm (16 at Bermagui, 14 at Eden, 6 at Port Kembla), because each
port's tables are measured from a level of its own. The page says so.

### A2. A beach takes the tide of the nearest gauge on the open coast

Along this coast the tide turns within minutes of the same time everywhere: over 2027 the five open-coast gauges, up to
300 km apart, are nearly always within 10 minutes of Ulladulla's, in the middle. Port Kembla, Jervis Bay, Ulladulla,
Bermagui and Eden serve every beach but the four nearest the head of Batemans Bay, which take the gauge there, where the
tide turns about 20 minutes later. Crookhaven Heads' gauge is not used: it is inside a river entrance and lags the ocean
beaches around it by about a quarter of an hour.

The page names the gauge and how far off it is, and says how close its times are to the beach's own: within about ten
minutes on the open coast; later, by an amount no gauge gives, inside a river or lake entrance; and up to 20 minutes later
at the beaches of outer Batemans Bay, between one gauge and the other.

### A3. "Every beach" is every beach the state's map names

`scripts/australia-beaches.mjs` builds `src/lib/australia-beaches.json` from the NSW Government's topographic map, which
draws each named beach as a line, and from its suburb and council boundaries, for the town, postcode and region (both CC
BY 4.0). Three places people swim that have no line come from the Composite Gazetteer of Australia (CC BY 4.0). The
script says what it renames and leaves out, and why:

- Three beaches on lakes with almost no tide, and one 15 km up a river that no gauge covers. An ocean tide there would
  be wrong.
- Two small beaches whose names on the map are slurs. The next beach along has the same tide.

Several names repeat (there are four Shelly Beaches), so an Australian beach is always shown with its town. The search
also knows the other names a few go by. Slugs are permanent, as for US beaches; the script keeps those already in the
file.

A beach named by a link or left by an earlier visit is always looked up in the list, and one that is not in it is passed
over: only the list says which gauge a beach's tides come from.

### A4. No warnings, said plainly

No free service this app may use gives surf warnings for Australia, so the page never checks and never seems to have
checked. A notice, always there and part of the static page, says that the app has no beach warnings for Australia. It
says what most of these beaches have in common, no lifeguards and frequent rips; tells people to swim where it is
patrolled and to keep out of river and lake entrances, above all as the tide goes out; and links to BeachSafe (Surf Life
Saving Australia) for patrol times and to the Bureau of Meteorology's warnings. The entrances are named on every page, not only
at the 15 beaches inside one, because many an ocean beach has one beside it. Where the page suggests low tide for rock
pools, it says to stay off rock platforms in a swell.

### A5. Sea conditions from NOAA's global products, read offshore

PacIOOS (the Pacific Islands Ocean Observing System, at the University of Hawaii) serves NOAA's WaveWatch III waves, GFS
wind and Coral Reef Watch sea temperature: free, keyless, and free to reuse with credit (the temperature's terms keep only
the years before 2002 for research, and the app reads the newest day). `src/lib/marine-australia.ts` reads them at
seven points at sea, one for each stretch of coast, so every beach of a stretch shares one cached answer: at most 21
requests in half an hour for each Cloudflare location, more only while one of the three does not answer, when it is asked
again after five minutes. A value whose own time is more than three hours off (six days for the satellite's daily
temperature) is dropped.

They are a model's values for the open sea, not a buoy's readings, so the page calls the surf "offshore": inside a bay it
is smaller. On the day this was written the model gave 3.04 m off Port Kembla and the wave buoy there read 3.06 m.

### A6. A page for each beach, with a week of its table built in

Each beach has a static page like a US one's. There are 413 and every one changes with each build, so each is built with
seven days of its table rather than thirty; the browser fills in the month. The export holds about 2,700 files and
80 MB, inside the free plan's 20,000 files.

Every page, a US beach's too, now carries the list of Australian beaches, since any of them can be searched for: 12 KB
compressed.

### A7. The UV index from MET Norway, on its terms

MET Norway's Locationforecast gives the UV index for any place on Earth, hour by hour for some two and a half days, for a
clear sky. Its terms of service (<https://api.met.no/doc/TermsOfService>, as revised on 2026-11-05) say that a person with
the authority to do so must read, understand and accept them before software uses the service. The owner accepted them on
2026-12-26. What they ask, and how `src/lib/uv-australia.ts` does it:

| They ask | The app |
|---|---|
| Say who is asking, with a contact | The app's name, address and `hello@northglass.io` in every request, the redirected one too |
| Outside the Nordic countries, the same request every third hour at most, and never before `Expires` | One request for each of the seven points at sea, kept in each Cloudflare location's cache and shared by everyone there. The next waits three hours, whatever came of the last, and longer when `Expires` or `Retry-After` says so (a week at most: the forecast itself reaches nine days) |
| Ask only for what changed | `If-Modified-Since`, with the last answer's own `Last-Modified` |
| Slow down at once when refused | A 403 or 429 waits as long as any other answer, and the log says `uv_refused` |
| Follow redirects | One, on their own host only; everywhere else the app follows none |
| Notice when a version is being withdrawn (a 203) | The log says `uv_deprecated`, and the forecast is still shown |
| Credit them, link the licence (CC BY 4.0), say what was changed, imply no endorsement | Named beside the index, and on the credits page |
| Send no personal data they would have to keep | Only a fixed point at sea, from the Worker: never the beach, the visitor's place or address |

A request is claimed in the cache, for its three hours, before it is made (`src/worker/lib/uv-forecast.ts`). So visitors who
come at the same moment do not each ask, and a request that is lost is not made again early. Two things can still bring one
forward: a cache may drop an entry before its time, and instances of the Worker that read an empty cache within the same
few milliseconds each find it unclaimed.

Each Cloudflare location asks for itself. That is a reading of the terms, not a line in them. They tell web servers to
"cache all API responses", limit the traffic of "all servers" together by the second (20 requests), and let a small site's
visitors ask from their own browsers; so the three hours are taken to bind each cache, not all of them at once. The most
this comes to is seven requests in three hours (twice that, were every one redirected) for each location with a visitor at
an Australian beach: a few an hour. One request for the whole app would need a shared store, which is not worth adding for
that. If MET Norway ever says otherwise, it is.

A visitor waits for the first forecast 1.5 seconds at most, and never for a later one: the sea conditions come at once, and
the forecast is there for the next page.

The page shows the index now, between sunrise and sunset, and any higher peak still to come; before sunrise, and for the
days after that the forecast covers to sunset, the day's peak. It never calls the highest of half a day the day's peak.
When there is no forecast the page leaves the index out: it is not a warning, and nothing on the page depends on it.

Cloud usually lowers a clear-sky index, thin cloud hardly at all, and the glare off broken cloud can raise it for a moment.
So the page says what it is rather than work out a lower number from the cloud forecast. The dot beside it takes the colour
of the worst still to come, not of the index now: a green dot at seven in the morning would say the wrong thing.

Not used: the same forecast's wind, which would be for the beach itself rather than the open sea. The wind and the waves
are better read together, for one place.

## Keeping it right

- `node scripts/australia-beaches.mjs` and `node scripts/australia-tides.mjs` rebuild the two data files. Neither runs in
  CI: read the diff before committing it.
- The constants change only with a new TICON release. Sea level rise moves the heights by a few millimetres a year.
- MET Norway announces changes to its terms and versions on <https://api.met.no/feed/news>. A change to
  `src/lib/uv-australia.ts` or `src/worker/lib/uv-forecast.ts` that would break what the owner accepted needs the owner
  first.
- The credits CC BY asks for are on the credits page (`/credits`), which the footer of every page and the picker link to.
  A new source gets its credit there, in the words its licence asks for (`test/app/credits.test.tsx`).
