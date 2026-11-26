/**
 * A tax parcel's owner: what kind of owner the roll names, and, for a
 * business, its record with the New York Department of State.
 *
 * The Department of State publishes every active corporation, LLC and
 * partnership on data.ny.gov: its type, where it was formed, its address for
 * service of process, its registered agent and, for a business corporation,
 * its chief executive. New York does not publish who an LLC's members are.
 *
 * Tax rolls abbreviate and truncate names ("4628 Group Inc" for "4628 GROUP,
 * INC."), so a search asks twice, once for names that start with the roll's
 * and once in full text, and ranks what comes back against the roll's name.
 * The card shows the best few; it never claims one is the owner.
 */

/** Active Corporations: Beginning 1800 (NYS Department of State), data.ny.gov. */
const NYS_ENTITIES_URL = 'https://data.ny.gov/resource/n9v6-gdp6.json';
/** The Department of State's own lookup, for the filing history and status. */
export const NYS_ENTITY_SEARCH_URL = 'https://apps.dos.ny.gov/publicInquiry/';
const ENTITY_FIELDS = [
  'dos_id',
  'current_entity_name',
  'initial_dos_filing_date',
  'county',
  'jurisdiction',
  'entity_type',
  'dos_process_name',
  'dos_process_address_1',
  'dos_process_address_2',
  'dos_process_city',
  'dos_process_state',
  'dos_process_zip',
  'chairman_name',
  'chairman_address_1',
  'chairman_address_2',
  'chairman_city',
  'chairman_state',
  'chairman_zip',
  'registered_agent_name',
  'registered_agent_address_1',
  'registered_agent_address_2',
  'registered_agent_city',
  'registered_agent_state',
  'registered_agent_zip',
  'location_name',
  'location_address_1',
  'location_address_2',
  'location_city',
  'location_state',
  'location_zip',
];
const SEARCH_LIMIT = 20;
/** Matches shown on the card, best first. */
export const MAX_OWNER_MATCHES = 3;
/** A match must share this much of the roll name's words to be shown. */
export const MIN_MATCH_SCORE = 0.5;
const CACHE_LIMIT = 50;

/**
 * The state roll's owner-type codes (`OWNER_TYPE`): 1 federal, 2 state,
 * 3 county, 4 city, 5 town, 6 village, 7 other municipal, 9 school district.
 * 8 is any private owner, person or company alike, so the name decides.
 */
const PUBLIC_OWNER_TYPES = new Set(['1', '2', '3', '4', '5', '6', '7', '9']);

/** Words that make a roll name a company's, each with its canonical form. */
const ENTITY_WORDS = new Map(
  Object.entries({
    LLC: 'LLC',
    PLLC: 'PLLC',
    LLP: 'LLP',
    LP: 'LP',
    INC: 'INC',
    INCORPORATED: 'INC',
    CORP: 'CORP',
    CORPORATION: 'CORP',
    CO: 'CO',
    COMPANY: 'CO',
    LTD: 'LTD',
    LIMITED: 'LTD',
    PC: 'PC',
    PARTNERSHIP: 'LP',
    PARTNERS: 'PARTNERS',
    ASSOCIATES: 'ASSOCIATES',
    ASSOC: 'ASSOCIATES',
    ASSN: 'ASSOCIATION',
    ASSOCIATION: 'ASSOCIATION',
    HOLDINGS: 'HOLDINGS',
    PROPERTIES: 'PROPERTIES',
    REALTY: 'REALTY',
    ENTERPRISES: 'ENTERPRISES',
    DEVELOPMENT: 'DEVELOPMENT',
    MANAGEMENT: 'MANAGEMENT',
    GROUP: 'GROUP',
    CHURCH: 'CHURCH',
    BANK: 'BANK',
    HDFC: 'HDFC',
    FUND: 'FUND',
  }),
);
/** Legal-form words, dropped from a name before words are compared. */
const FORM_WORDS = new Set([
  'LLC',
  'PLLC',
  'LLP',
  'LP',
  'INC',
  'CORP',
  'CO',
  'LTD',
  'PC',
]);
const PUBLIC_WORDS =
  /\b(CITY|TOWN|VILLAGE|COUNTY|STATE) OF\b|\bOF (NEW YORK|NY)\b|\bUNITED STATES\b|\bSCHOOL DIST|\bCSD\b|\bBOARD OF EDUCATION\b|\bHOUSING AUTHORITY\b|\bWATER (BOARD|AUTHORITY)\b|\bSEWER (DIST|AUTHORITY)\b|\bFIRE DIST/;
const TRUST_WORDS =
  /\b(TRUST|TRUSTEE|TRUSTEES|TRST|REVOCABLE|IRREVOCABLE|ESTATE)\b/;

/** Upper case, punctuation to spaces, one space between words. */
function words(text) {
  return (
    String(text ?? '')
      .toUpperCase()
      .replace(/&/g, ' AND ')
      .replace(/[^A-Z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // Initials written with stops ("A.C.G.", "L.L.C.") read as one word.
      .replace(/\b[A-Z](?: [A-Z]\b)+/g, (run) => run.replaceAll(' ', ''))
  );
}

/**
 * What kind of owner a roll names.
 * @param {string|null} name The roll's owner name.
 * @param {string|null} [ownerType] The state roll's `OWNER_TYPE` code.
 * @returns {'government'|'business'|'trust'|'person'|null}
 */
export function classifyOwner(name, ownerType = null) {
  const text = words(name);
  if (!text) return null;
  if (PUBLIC_OWNER_TYPES.has(String(ownerType ?? '').trim()))
    return 'government';
  if (PUBLIC_WORDS.test(text)) return 'government';
  const tokens = text.split(' ');
  if (tokens.some((token) => ENTITY_WORDS.has(token))) return 'business';
  if (TRUST_WORDS.test(text)) return 'trust';
  // A name that starts with a number ("1180 Abbott") is a company's.
  if (/^\d/.test(text)) return 'business';
  return 'person';
}

/**
 * Whether a roll's second owner is the rest of the first's name, cut where
 * the field ran out: the first has no "Last, First" comma, and the second
 * starts or ends with a company word ("Trust Co", "Holdings LLC").
 * @param {string|null} first
 * @param {string|null} second
 * @returns {boolean}
 */
export function continuesName(first, second) {
  if (!first || !second || first.includes(',') || second.includes(','))
    return false;
  const tokens = words(second).split(' ').filter(Boolean);
  if (!tokens.length || tokens.length > 4) return false;
  if (classifyOwner(first) === 'government') return false;
  const companyWord = (token) => ENTITY_WORDS.has(token) || token === 'TRUST';
  return (
    companyWord(tokens[0]) ||
    (tokens[0] === 'AND' && companyWord(tokens.at(-1))) ||
    (tokens.length <= 2 && FORM_WORDS.has(ENTITY_WORDS.get(tokens.at(-1))))
  );
}

/**
 * A company name reduced for comparing: canonical words with the legal form
 * ("LLC", "INC") left out.
 * @param {string} name
 * @returns {string[]}
 */
export function nameTokens(name) {
  const text = words(name);
  return text
    .split(' ')
    .filter(Boolean)
    .map((token) => ENTITY_WORDS.get(token) || token)
    .filter((token) => !FORM_WORDS.has(token) && token !== 'THE');
}

/**
 * How closely a record's name matches the roll's, 0 to 1: the share of the
 * roll's words the record has, less half as much for the share of words it adds. Tax
 * rolls cut long names short, so the roll's words count most.
 * @param {string} rollName
 * @param {string} entityName
 * @returns {number}
 */
export function nameScore(rollName, entityName) {
  const roll = nameTokens(rollName);
  const entity = nameTokens(entityName);
  if (!roll.length || !entity.length) return 0;
  const left = [...entity];
  let shared = 0;
  for (const token of roll) {
    // The roll's last word may be cut off mid-word.
    const at = left.findIndex(
      (other) =>
        other === token ||
        (token === roll.at(-1) && token.length >= 3 && other.startsWith(token)),
    );
    if (at >= 0) {
      shared += 1;
      left.splice(at, 1);
    }
  }
  const covered = shared / roll.length;
  const extra = left.length / entity.length;
  return Math.max(0, Math.min(1, covered - extra * 0.5));
}

const soqlText = (value) => `'${String(value).replaceAll("'", "''")}'`;

function searchUrl(params) {
  const url = new URL(NYS_ENTITIES_URL);
  url.searchParams.set('$select', ENTITY_FIELDS.join(','));
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  url.searchParams.set('$limit', String(SEARCH_LIMIT));
  return url.href;
}

/**
 * The two requests for a roll name: records whose name starts with the
 * roll's words before its legal form, and a full-text search of them.
 * @param {string} name
 * @returns {string[]} Empty when the name has no words to search.
 */
export function ownerSearchUrls(name) {
  const text = words(name);
  const tokens = text.split(' ').filter(Boolean);
  // Leave the legal form off the end: "1180 ABBOTT" finds "1180 ABBOTT, LLC".
  while (tokens.length > 1 && FORM_WORDS.has(ENTITY_WORDS.get(tokens.at(-1))))
    tokens.pop();
  if (!tokens.length) return [];
  const prefix = tokens.join(' ');
  return [
    searchUrl({
      $where: `starts_with(current_entity_name, ${soqlText(prefix)})`,
      $order: 'current_entity_name',
    }),
    searchUrl({ $q: prefix }),
  ];
}

function clean(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text ? text : null;
}

function zip(value) {
  const text = clean(value);
  return text ? text.replace(/^(\d{5})(\d{4})$/, '$1-$2') : null;
}

/** A name and address from a record's prefixed columns, or null when blank. */
function party(row, prefix, { named = true } = {}) {
  const name = named ? clean(row[`${prefix}_name`]) : null;
  const street = [row[`${prefix}_address_1`], row[`${prefix}_address_2`]]
    .map(clean)
    .filter(Boolean)
    .join(', ');
  const place = [clean(row[`${prefix}_city`]), clean(row[`${prefix}_state`])]
    .filter(Boolean)
    .join(', ');
  const city = [place, zip(row[`${prefix}_zip`])].filter(Boolean).join(' ');
  const address = [street, city].filter(Boolean).join(', ') || null;
  if (!name && !address) return null;
  return { name, address };
}

/**
 * One record per company, as the card shows it.
 * @param {unknown} rows The data.ny.gov answer.
 * @returns {Array<{ id: string, name: string, type: string|null, jurisdiction: string|null, county: string|null, filed: string|null, process: object|null, chief: object|null, agent: object|null, office: object|null }>}
 */
export function readEntities(rows) {
  const seen = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = clean(row?.dos_id);
    const name = clean(row?.current_entity_name);
    if (!id || !name || seen.has(id)) continue;
    const filed = clean(row.initial_dos_filing_date);
    seen.set(id, {
      id,
      name,
      type: clean(row.entity_type),
      jurisdiction: clean(row.jurisdiction),
      county: clean(row.county),
      filed:
        filed && /^\d{4}-\d{2}-\d{2}/.test(filed) ? filed.slice(0, 10) : null,
      process: party(row, 'dos_process'),
      chief: party(row, 'chairman'),
      agent: party(row, 'registered_agent'),
      office: party(row, 'location'),
    });
  }
  return [...seen.values()];
}

/**
 * The records worth showing for a roll name, best first, each with its
 * `score`: no more than MAX_OWNER_MATCHES, none below MIN_MATCH_SCORE.
 * @param {string} rollName
 * @param {ReturnType<typeof readEntities>} entities
 */
export function rankEntities(rollName, entities) {
  return entities
    .map((entity) => ({ ...entity, score: nameScore(rollName, entity.name) }))
    .filter((entity) => entity.score >= MIN_MATCH_SCORE)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, MAX_OWNER_MATCHES);
}

/**
 * The company named for service of process, when it is neither the record's
 * own company nor a registered-agent service: often the parent or manager,
 * worth looking up in turn.
 * @param {ReturnType<typeof readEntities>[number]} entity
 * @returns {string|null}
 */
export function processCompany(entity) {
  const raw = entity?.process?.name;
  if (!raw) return null;
  const name = raw.replace(/^C\s*\/\s*O\s+/i, '').trim();
  if (!name || classifyOwner(name) !== 'business') return null;
  if (
    nameScore(entity.name, name) >= 0.99 &&
    nameScore(name, entity.name) >= 0.99
  )
    return null;
  if (entity.agent?.name && words(entity.agent.name) === words(name))
    return null;
  // Registered-agent services act for thousands of companies.
  if (
    /\b(CORPORATION SERVICE|CT CORPORATION|REGISTERED AGENTS?|INCORP SERVICES|NATIONAL REGISTERED|COGENCY GLOBAL|UNITED STATES CORPORATION AGENTS|LEGALINC|NORTHWEST REGISTERED|BUSINESS FILINGS)\b/.test(
      words(name),
    )
  )
    return null;
  return name;
}

const cache = new Map();

/**
 * The Department of State records that best match a roll name, kept for
 * the session. A failed search is not kept, so the next look tries again.
 * @param {string} name
 * @param {{ fetchImpl?: typeof fetch, signal?: AbortSignal }} [options]
 * @returns {Promise<ReturnType<typeof rankEntities>>}
 */
export function searchOwnerRecords(
  name,
  { fetchImpl = globalThis.fetch, signal } = {},
) {
  const urls = ownerSearchUrls(name);
  if (!urls.length) return Promise.resolve([]);
  const key = words(name);
  const known = cache.get(key);
  if (known) return known;
  const pending = (async () => {
    const answers = await Promise.all(
      urls.map(async (url) => {
        const response = await fetchImpl(url, {
          signal,
          headers: { Accept: 'application/json' },
        });
        if (!response.ok)
          throw new Error(`corporation records answered ${response.status}`);
        return response.json();
      }),
    );
    return rankEntities(name, readEntities(answers.flat()));
  })();
  cache.set(key, pending);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/** Forget cached searches (tests). */
export function clearOwnerRecordCache() {
  cache.clear();
}
