# Earth & Space Explorer

Four interactive web apps that turn public NASA data into something you can browse, filter and compare. Built with plain HTML, CSS and JavaScript: no framework and no build step.

**Live site: https://bithikamohanty.github.io/earth-space-explorer/**

## Projects

### ☄️ [Asteroid Close-Approach Tracker](https://bithikamohanty.github.io/earth-space-explorer/asteroid-tracker/)

Shows asteroids passing near Earth over a date range of up to seven days.

- Summary of total, potentially hazardous, closest and largest asteroids
- Charts of flybys per day and the closest passes, measured in lunar distances
- Searchable, sortable table with a hazardous-only filter

### 🌍 [Wildfire & Storm Map](https://bithikamohanty.github.io/earth-space-explorer/wildfire-storm-map/)

Maps natural events around the world, including wildfires, severe storms, volcanoes and floods.

- Eight event categories, each with its own colour and marker shape
- Filters for name, status, date range and category
- Event details with coordinates, sources and the path of moving events

### 🌡️ [Global Warming Visualiser](https://bithikamohanty.github.io/earth-space-explorer/global-warming/)

Explores how Earth's temperature has changed since 1880, compared with the 1951–1980 average.

- Animated yearly chart with NASA's smoothed trend line
- Warming stripes, a globe coloured by latitude band, and a hemisphere comparison
- Monthly data, 30-year warming rate and a single-year explorer, in °C or °F

### 🔭 [Space Picture Explorer](https://bithikamohanty.github.io/earth-space-explorer/space-picture-explorer/)

Browses NASA's astronomy images and videos.

- Astronomy Picture of the Day, with its archive back to 1995
- Search across the NASA Image and Video Library
- Favourites saved in your browser

## Data sources

| Project | Source | How it loads |
|---|---|---|
| Asteroid Tracker | [NASA NeoWs](https://api.nasa.gov/) | Live, using an API key |
| Wildfire & Storm Map | [NASA EONET v3](https://eonet.gsfc.nasa.gov/) | Live |
| Global Warming Visualiser | [NASA GISTEMP v4](https://data.giss.nasa.gov/gistemp/) | CSV files stored in this repository |
| Space Picture Explorer | [APOD](https://science.nasa.gov/apod/) and the [NASA Image and Video Library](https://images.nasa.gov/) | Live |

NASA's GISTEMP server doesn't allow direct requests from a browser, so its CSV files are included unmodified. The current copies are dated 9 December 2026.

## Built with

- HTML, CSS and JavaScript
- Canvas 2D for the map markers, temperature charts and globe
- [Leaflet 1.9.4](https://leafletjs.com/) with OpenStreetMap tiles for the map

## Run it locally

You need Git and Python 3, or any other local web server.

```bash
git clone https://github.com/Bithikamohanty/earth-space-explorer.git
cd earth-space-explorer
python3 -m http.server 8000
```

Then open http://localhost:8000. Opening the HTML files directly won't fully work, because browsers block the Global Warming Visualiser from reading its CSV files that way.

## Project structure

```text
earth-space-explorer/
├── index.html, style.css, script.js   Portfolio homepage
├── asteroid-tracker/
├── wildfire-storm-map/
├── global-warming/
│   └── data/                          NASA GISTEMP CSV files
└── space-picture-explorer/
```

Each project folder has its own `index.html`, `style.css` and `script.js`.

## Known limitations

- **Asteroid Tracker:** it uses NASA's shared `DEMO_KEY`, which has a low request limit. If the page says the limit has been reached, wait and try again. When running your own copy, you can get a free key at [api.nasa.gov](https://api.nasa.gov/) and set `API_KEY` in `asteroid-tracker/script.js`. Any key in that file is visible to visitors.
- **Wildfire & Storm Map:** NASA's event service can be slow, so the map may take 10–20 seconds or more to load.
- **Global Warming Visualiser:** the data only updates when the CSV files are replaced. Update `SNAPSHOT_DATE` in `global-warming/script.js` at the same time.

## Credits

Data and imagery come from NASA and the sources credited in each project. Many Astronomy Picture of the Day images belong to their photographers and are not in the public domain. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

This is an independent portfolio project. It is not affiliated with or endorsed by NASA.
