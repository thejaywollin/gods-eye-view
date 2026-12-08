#!/usr/bin/env node
/**
 * Build the bundled port list read by `src/data/portIndex.js`:
 *
 *   src/data/local_data/world_port_index/ports.json
 *     NGA World Port Index (Pub. 150), public domain: each port's name,
 *     alternate name, UN/LOCODE, country, position and harbour size.
 *
 * NGA's own download (msi.nga.mil) is the source; the build reads a pinned
 * Internet Archive capture of it so a rerun reproduces the pack byte for
 * byte. Pass `--csv <file>` to build from a CSV already downloaded (the
 * UpdatedPub150.csv NGA serves, gzipped or not).
 *
 * Usage:
 *   node scripts/build-world-port-index.mjs [--csv <file>]
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(
  ROOT,
  'src/data/local_data/world_port_index/ports.json',
);

export const SOURCE = Object.freeze({
  origin:
    'https://msi.nga.mil/api/publications/download?type=view&key=16920959/SFH00000/UpdatedPub150.csv',
  url: 'https://web.archive.org/web/20260929232408id_/https://msi.nga.mil/api/publications/download?type=view&key=16920959/SFH00000/UpdatedPub150.csv',
  // SHA-256 of the CSV text (after gunzip when served gzipped).
  sha256: '98f011dfd4ce876a198a0d2849da6746cff6ccf07adf7cd1da49e48acf863f58',
  edition: 'Pub. 150, 33rd Edition (capture of 2026-09-29)',
});

/** Harbour size, as one letter: Large, Medium, Small, Very small. */
const SIZE = { Large: 'L', Medium: 'M', Small: 'S', 'Very Small': 'V' };

/** WPI country names Intl does not spell the same way, as ISO 3166-1 codes. */
const COUNTRY_FIXES = Object.freeze({
  'Bosnia and Herzegovina': 'BA',
  Burma: 'MM',
  'Cabo Verde': 'CV',
  'Congo (Brazzaville)': 'CG',
  'Congo (Kinshasa)': 'CD',
  "Cote D'Ivoire": 'CI',
  "Cote d'Ivoire": 'CI',
  Curacao: 'CW',
  Czechia: 'CZ',
  'Falkland Islands (Islas Malvinas)': 'FK',
  'Faroe Islands': 'FO',
  'French Southern and Antarctic Lands': 'TF',
  'Gambia, The': 'GM',
  'Bahamas, The': 'BS',
  'Heard Island and McDonald Islands': 'HM',
  'Korea, North': 'KP',
  'Korea, South': 'KR',
  'Micronesia, Federated States of': 'FM',
  Macau: 'MO',
  'Netherlands Antilles': 'CW',
  'Saint Helena, Ascension, and Tristan da Cunha': 'SH',
  'Saint Barthelemy': 'BL',
  'Saint Kitts and Nevis': 'KN',
  'Saint Lucia': 'LC',
  'Saint Martin': 'MF',
  'Saint Pierre and Miquelon': 'PM',
  'Saint Vincent and the Grenadines': 'VC',
  'Sao Tome and Principe': 'ST',
  'Sint Maarten': 'SX',
  'South Georgia and South Sandwich Islands': 'GS',
  'Svalbard': 'SJ',
  'Trinidad and Tobago': 'TT',
  Turkey: 'TR',
  'Turks and Caicos Islands': 'TC',
  'United States Minor Outlying Islands': 'UM',
  'Virgin Islands': 'VI',
  'Virgin Islands, British': 'VG',
  'Wallis and Futuna': 'WF',
  'West Bank': 'PS',
  'Gaza Strip': 'PS',
  Reunion: 'RE',
  Curaçao: 'CW',
  'Hong Kong': 'HK',
  Russia: 'RU',
  'United Kingdom': 'GB',
  France: 'FR',
  Timor: 'TL',
  'Timor-Leste': 'TL',
  Eswatini: 'SZ',
  'North Macedonia': 'MK',
  'Cocos (Keeling) Islands': 'CC',
  'Federated States of Micronesia': 'FM',
  'Johnson Atoll': 'UM',
  'Wake Island': 'UM',
  'Midway Islands': 'UM',
});

function isoByName() {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const map = new Map();
  for (let a = 65; a < 91; a += 1)
    for (let b = 65; b < 91; b += 1) {
      const code = String.fromCharCode(a, b);
      // Withdrawn and user-assigned codes Intl still names.
      if (['FX', 'UK', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'TP', 'YU', 'DY', 'HV', 'BU', 'ZR', 'CS', 'NT', 'AN', 'DD', 'SU'].includes(code))
        continue;
      try {
        const name = names.of(code);
        if (name && name !== code) map.set(name.toLowerCase(), code);
      } catch {
        /* not a region */
      }
    }
  return map;
}

/** Parse CSV text with quoted fields into rows of strings. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const clean = (value) => String(value ?? '').trim();

async function sourceText(csvPath) {
  let bytes;
  if (csvPath) bytes = await readFile(csvPath);
  else {
    const response = await fetch(SOURCE.url);
    if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  return bytes.toString('utf8').replace(/^﻿/, '');
}

async function main() {
  const args = process.argv.slice(2);
  const csvIndex = args.indexOf('--csv');
  const text = await sourceText(csvIndex >= 0 ? args[csvIndex + 1] : null);
  const sha256 = createHash('sha256').update(text).digest('hex');
  if (sha256 !== SOURCE.sha256)
    console.warn(
      `[wpi] source SHA-256 ${sha256} differs from the pinned ${SOURCE.sha256}`,
    );
  const [header, ...rows] = parseCsv(text);
  const col = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Column missing: ${name}`);
    return index;
  };
  const columns = {
    wpi: col('World Port Index Number'),
    name: col('Main Port Name'),
    alternate: col('Alternate Port Name'),
    locode: col('UN/LOCODE'),
    country: col('Country Code'),
    size: col('Harbor Size'),
    lat: col('Latitude'),
    lon: col('Longitude'),
  };
  const iso = isoByName();
  const unknownCountries = new Set();
  const ports = [];
  for (const row of rows) {
    if (row.length < header.length) continue;
    const lat = Number(row[columns.lat]);
    const lon = Number(row[columns.lon]);
    const name = clean(row[columns.name]);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const locode = clean(row[columns.locode]).replace(/\s+/g, '').toUpperCase();
    const countryName = clean(row[columns.country]);
    const country =
      COUNTRY_FIXES[countryName] ||
      iso.get(countryName.toLowerCase()) ||
      (/^[A-Z]{5}$/.test(locode) ? locode.slice(0, 2) : '');
    if (!country) unknownCountries.add(countryName);
    ports.push([
      Number(row[columns.wpi]),
      name,
      clean(row[columns.alternate]),
      /^[A-Z]{2}[A-Z2-9]{3}$/.test(locode) ? locode : '',
      country,
      Number(lat.toFixed(4)),
      Number(lon.toFixed(4)),
      SIZE[clean(row[columns.size])] || '',
    ]);
  }
  ports.sort((a, b) => a[0] - b[0]);
  if (unknownCountries.size)
    console.warn('[wpi] countries without a code:', [...unknownCountries]);
  const pack = {
    meta: {
      title: 'NGA World Port Index',
      source: SOURCE.origin,
      capture: SOURCE.url,
      edition: SOURCE.edition,
      sha256,
      licence: 'Public domain (US Government work)',
      fields: ['wpi', 'name', 'alternate', 'locode', 'country', 'lat', 'lon', 'size'],
      sizes: { L: 'Large', M: 'Medium', S: 'Small', V: 'Very small' },
    },
    ports,
  };
  await mkdir(path.dirname(OUT), { recursive: true });
  // One port a line: diffs stay readable when NGA updates the index.
  const body = ports.map((port) => JSON.stringify(port)).join(',\n');
  await writeFile(
    OUT,
    `{"meta":${JSON.stringify(pack.meta)},\n"ports":[\n${body}\n]}\n`,
  );
  console.log(`[wpi] ${ports.length} ports → ${path.relative(ROOT, OUT)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
