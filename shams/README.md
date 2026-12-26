# Shams

Shows how much direct sun a specific flat gets. Tap the wall the window is on, choose the floor, and get hours of sun with a likely range. The app then asks for the one floor count that would narrow the range most.

Static site: no server, no API key, no build step. Works worldwide where buildings are mapped. French, Arabic and English.

    python3 -m http.server      # from the repository root, then open /shams/
    npm test                    # engine tests, offline
    node tools/validate.mjs 33.588 -7.633 100   # accuracy check on real buildings, needs network

## Two versions

- `/shams/`: the detailed version. Tap a wall, see ranges and a month-by-hour chart.
- `/shams/easy/`: for people who are not comfortable with maps or apps. Four plain questions (building, what the window looks onto, floor, balcony), then the view from the window with the sun moving across it.

Both use the same engine and the same link format, so a link from one opens in the other. The easy version does not support adding missing buildings or sun observations. In it the window is placed at the middle of the longest wall on the chosen side.

## How it works

1. `lib/tiles.js` reads building footprints and floor counts from Overture Maps tiles.
2. `lib/engine.js` finds the wall, casts a ray per degree, and builds the skyline seen from the window.
3. `lib/sun.js` gives the sun's position. The window is lit when the sun is in front of the wall and above the skyline.
4. 240 simulated versions of the street, with heights, distance and direction varied by their known errors, give the range (10th to 90th percentile). The question asked is about the building whose height explains most of the remaining spread.
5. "Someone at the flat saw sun or shade at this time" reweights those versions. No camera or compass is needed.
6. `lib/terrain.js` adds hills and mountains between 1 km and about 20 km away.

Heights come from, in order: the user's count, mapped floors (3 m each plus 1 m), mapped height, the median of up to 8 mapped neighbours within 150 m, then 3 levels.

## What was measured (26 December 2026)

Share of Overture buildings with a floor count (the extracts cover city areas, not whole administrative cities):

| Area | Buildings | With floors |
| --- | --- | --- |
| Casablanca, whole extract | 125,035 | 4% |
| Casablanca Gauthier / Maarif / Anfa | 1,630 / 1,572 / 2,288 | 37% / 30% / 22% |
| Casablanca Sidi Maarouf, Ain Sebaa, Sidi Moumen | 7,636 | about 0% |
| Rabat, whole extract; Agdal; Hay Riad | 73,365 / 1,749 / 2,324 | 11% / 25% / 13% |
| Tangier centre | 1,312 | 9% |
| Marrakech, Agadir, Fes extracts | 210,712 | about 0% |

Height error against mapped floor counts (3 m per floor plus 1 m):

| Source | Error (RMSE) | Notes |
| --- | --- | --- |
| GlobalBuildingAtlas | 5.5 m Casablanca, 4.0 m Rabat, 5.0 m Marrakech | 1,256 matched buildings. Six-floor buildings read 13 m instead of 19 m. Only 16% (Casablanca) and 4% (Rabat) of tagged footprints matched. Non-commercial licence. Not used. |
| Median of mapped neighbours | 4.3 m Casablanca, 2.4 m Rabat, 8.4 m Tangier | Likely optimistic: mapped buildings cluster together. Used. |

Sun-hour error on 100 flats per area, with real footprints and all floor counts within 100 m hidden:

| Area | 21 Dec, map only | after 1 answer | after 2 | true value inside range, map only (Dec / Mar / Jun) |
| --- | --- | --- | --- | --- |
| Casablanca 33.588, -7.633 | 0.72 h | 0.39 h | 0.30 h | 90 / 89 / 81% |
| Casablanca 33.578, -7.632 | 0.75 h | 0.46 h | 0.38 h | 84 / 84 / 86% |
| Rabat Agdal | 0.36 h | 0.26 h | 0.21 h | 98 / 98 / 97% |

"True" here means computed from mapped floor counts. **No result has been checked in a real flat.** The test areas are the best mapped ones, so expect worse elsewhere.

## Known limits

- Clear sky only. Trees, side walls of balconies, roof structures and slopes closer than 1 km are ignored.
- Missing or misplaced footprints are not part of the range. The app warns when few buildings are mapped.
- Answers are kept in the visitor's browser and in shared links. They are not shared between users.
- Short Google Maps links (maps.app.goo.gl) cannot be read by a static page; full links and coordinates can.
- Search uses the public Nominatim server, which is meant for light use. Replace it before any real launch.

## Data and licences

Buildings: Overture Maps (OpenStreetMap and Microsoft, ODbL). Map: OpenFreeMap, OpenMapTiles, OpenStreetMap. Elevation: Terrain Tiles on AWS. Libraries in `vendor/`: see `vendor/LICENSES.txt`.
