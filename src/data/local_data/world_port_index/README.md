# World Port Index pack

`ports.json` holds 3,807 ports from the US National Geospatial-Intelligence
Agency's **World Port Index** (Pub. 150), one port a line:

```
[wpiNumber, name, alternateName, unLocode, countryIso2, lat, lon, harbourSize]
```

`harbourSize` is the WPI letter (L, M, S, V). 3,291 ports carry a UN/LOCODE.
The vessel card reads it through `src/data/portIndex.js` to match an AIS
destination to a port and to find the nearest port and whether a ship is in
port or at anchorage (`server/providers/vessels/vessel-card.js`).

**Licence:** a US Government work, public domain. Credited as "Ports: NGA
World Port Index" as a courtesy.

**Source:** NGA's own download (`msi.nga.mil`, `UpdatedPub150.csv`) did not
resolve when this pack was built, so the build reads the Internet Archive's
capture of that same file; the URL and its SHA-256 are pinned in the script.

**Regenerate:**

```
node scripts/build-world-port-index.mjs
node scripts/build-world-port-index.mjs --csv path/to/UpdatedPub150.csv
```

The second form reads a local copy of the CSV (plain or gzipped) instead of
downloading it. A few country names in the CSV are mapped to ISO codes by
hand (`COUNTRY_FIXES` in the script).
