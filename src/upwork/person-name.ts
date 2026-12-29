/**
 * A person's name as the contact services need it: the first and last name, with titles ("Dr."),
 * degrees ("MBA"), a nickname in quotes and middle names set apart. Plain rules, no AI.
 *
 * Real cards, 2026-12-15 (CONTACT-ENGINE-PLAN.md): "Dr. Leemon Baird" was read with the first name
 * "Dr"; 'Xinguo "Mike" Wang' did not fit "Mike Wang"; Icypeas got the last name "Houston Moncure"
 * for "Andrew Houston Moncure"; Prospeo lists "Enmanuel Cruz" for "Enmanuel Cruz De Jesús".
 */
import { squash } from './contact-text.js';

/** Before a name, not part of it. */
const TITLE = /^(?:dr|doctor|mr|mrs|ms|miss|mx|prof|professor|sir|dame|eng|engr|hon|rev)\.?$/i;
/** After a name: degrees and generations. A one-letter last name ("Lawrence V.") is no degree. */
const SUFFIX = /^(?:jr|sr|ii|iii|iv|phd|ph\.d|md|m\.d|mba|cpa|cfa|pmp|cissp|cisa|cism|esq|rn|dds|dmd|msc|bsc|mph|frcs)\.?$/i;
/** Words that belong to the last name before it: "Da Silva", "St. Martin", "De Jesús", "van der Berg". */
const PARTICLES = new Set(['de', 'del', 'della', 'der', 'den', 'da', 'das', 'do', 'dos', 'du', 'van', 'von', 'la', 'le', 'di', 'st', 'ste', 'saint', 'bin', 'ibn', 'al', 'el', 'ter', 'ten', 'zu', 'y']);

const isInitial = (word: string) => /^\p{L}\.?$/u.test(word);
const isParticle = (word: string) => PARTICLES.has(word.toLowerCase().replace(/\.$/, ''));

export interface NameParts {
  /** The name without titles, degrees and nickname, middle names kept: "Andrew Houston Moncure". */
  clean: string;
  first: string | null;
  /** Middle names and initials. */
  middle: string[];
  /** With its particles: "Da Silva", "St. Martin". Null: one word only. */
  last: string | null;
  /** In quotes or brackets: "Mike" of 'Xinguo "Mike" Wang', "Yasmine" of "Naila Yasmin (Yasmine) Hamrioui". */
  nick: string | null;
}

const NICK = /["“”«»]([^"“”«»]+)["“”«»]|\(([^)]+)\)/g;

export function nameParts(name: string | null | undefined): NameParts {
  let text = (name ?? '').trim();
  let nick: string | null = null;
  for (const m of text.matchAll(NICK)) {
    const inner = (m[1] ?? m[2] ?? '').trim().split(/\s+/)[0] ?? '';
    if (!nick && /^\p{L}[\p{L}'’.-]*$/u.test(inner) && !SUFFIX.test(inner)) nick = inner;
  }
  text = text.replace(NICK, ' ');
  // "Jorge Conde-Berrocal, MBA, CISSP": the degrees after a comma go; anything else stays as written.
  const [head = '', ...tail] = text.split(',');
  text = [head, ...tail.filter((part) => !part.trim().split(/\s+/).every((w) => !w || SUFFIX.test(w)))].join(' ');
  const words = text.split(/\s+/).filter((w) => w && /[\p{L}\p{N}]/u.test(w));
  while (words.length > 1 && TITLE.test(words[0]!)) words.shift();
  while (words.length > 1 && SUFFIX.test(words.at(-1)!)) words.pop();
  const clean = words.join(' ');
  if (!words.length) return { clean, first: null, middle: [], last: null, nick };
  if (words.length === 1) return { clean, first: words[0]!, middle: [], last: null, nick };
  let start = words.length - 1;
  while (start - 1 >= 1 && isParticle(words[start - 1]!)) start -= 1;
  const last = words.slice(start).join(' ');
  const given = words.slice(0, start);
  // "E M Moinuddin Hyder": the first written-out name is the first name, the initials before it middle ones.
  const firstIndex = isInitial(given[0]!) ? Math.max(0, given.findIndex((w) => !isInitial(w))) : 0;
  const first = given[firstIndex]!;
  return { clean, first, middle: given.filter((_, i) => i !== firstIndex), last, nick: nick && squash(nick) !== squash(first) ? nick : null };
}

/** The first and last name only: "Andrew Moncure" for "Andrew Houston Moncure", "Leemon Baird" for "Dr. Leemon Baird". */
export function firstLast(name: string | null | undefined): string {
  const p = nameParts(name);
  return p.first && p.last ? `${p.first} ${p.last}` : p.clean;
}

/** Short forms of first names: "Mike" is "Michael" (Prospeo lists people by their formal name). */
const SHORT_FORMS: Record<string, string[]> = {
  michael: ['mike', 'mikey', 'mick'],
  robert: ['rob', 'bob', 'bobby', 'robbie'],
  william: ['will', 'bill', 'billy', 'liam'],
  james: ['jim', 'jimmy', 'jamie'],
  richard: ['rick', 'rich', 'ricky', 'dick'],
  thomas: ['tom', 'tommy'],
  david: ['dave'],
  daniel: ['dan', 'danny'],
  joseph: ['joe', 'joey'],
  christopher: ['chris'],
  christine: ['chris', 'tina'],
  matthew: ['matt'],
  nicholas: ['nick', 'nicky'],
  alexander: ['alex'],
  alexandra: ['alex', 'lexi'],
  samuel: ['sam', 'sammy'],
  samantha: ['sam'],
  anthony: ['tony'],
  steven: ['steve'],
  stephen: ['steve'],
  edward: ['ed', 'eddie', 'ted'],
  andrew: ['andy', 'drew'],
  gregory: ['greg'],
  patrick: ['pat'],
  patricia: ['pat', 'patty', 'trish'],
  benjamin: ['ben', 'benji'],
  jonathan: ['jon', 'jonny'],
  timothy: ['tim'],
  kenneth: ['ken', 'kenny'],
  ronald: ['ron'],
  donald: ['don'],
  lawrence: ['larry'],
  gerald: ['jerry'],
  frederick: ['fred'],
  jeffrey: ['jeff'],
  charles: ['charlie', 'chuck'],
  zachary: ['zach', 'zack'],
  joshua: ['josh'],
  nathan: ['nate'],
  nathaniel: ['nate', 'nat'],
  vincent: ['vince'],
  raymond: ['ray'],
  katherine: ['kate', 'katie', 'kathy'],
  catherine: ['cathy', 'kate', 'katie'],
  elizabeth: ['liz', 'beth', 'lizzie', 'betty', 'eliza'],
  jennifer: ['jen', 'jenny'],
  margaret: ['maggie', 'peggy', 'meg'],
  rebecca: ['becky'],
  susan: ['sue', 'suzy'],
  victoria: ['vicky', 'tori'],
  abigail: ['abby'],
  deborah: ['debbie', 'deb'],
  jessica: ['jess'],
};
const FORMAL = new Map<string, string[]>();
for (const [formal, shorts] of Object.entries(SHORT_FORMS)) for (const short of shorts) FORMAL.set(short, [...(FORMAL.get(short) ?? []), formal]);
/** The first names a squashed first name may stand for: itself, and the formal ones of a short form. */
const firstForms = (first: string) => [first, ...(FORMAL.get(first) ?? [])];
/** The same first name, or a short form of it ("mike", "michael"). Squashed words. */
export const sameFirst = (x: string, y: string) => x === y || firstForms(x).some((a) => firstForms(y).includes(a));

/** The first names a person goes by, squashed: the first name and the nickname. */
const firstsOf = (p: NameParts) => [p.first, p.nick].map((w) => squash(w)).filter(Boolean);
/** The last name squashed, as written ("dasilva") and its last word ("silva"). */
const lastsOf = (p: NameParts) => {
  if (!p.last) return [];
  return [...new Set([squash(p.last), squash(p.last.split(/\s+/).at(-1))])].filter(Boolean);
};
/** Words that may be a last name: the last name, and middle names written out (Spanish double names: "Cruz De Jesús"). */
const surnamesOf = (p: NameParts) => [...lastsOf(p), ...p.middle.filter((w) => !isInitial(w) && !isParticle(w)).map(squash)].filter((w) => w.length >= 2);

const firstFits = (x: NameParts, y: NameParts) => firstsOf(x).some((a) => firstsOf(y).some((b) => sameFirst(a, b)));

/**
 * The same person's name: the same first name (a short form or a nickname does not matter) and the same last
 * name; a middle name, an initial, a title, or a second last name left out does not matter ("Enmanuel Cruz" for
 * "Enmanuel Cruz De Jesús"). One word each: the same first name.
 */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [nameParts(a), nameParts(b)];
  if (!x.first || !y.first || !firstFits(x, y)) return false;
  if (!x.last || !y.last) return !x.last && !y.last;
  const [lx, ly] = [lastsOf(x), lastsOf(y)];
  if (lx.some((w) => ly.includes(w))) return true;
  // An initial is no last name here ("Robin S."): `fitsName` takes those.
  if (isInitial(x.last) || isInitial(y.last)) return false;
  return ly.some((w) => surnamesOf(x).includes(w)) || lx.some((w) => surnamesOf(y).includes(w));
}

/** The same first name, a short form of it ("Ben", "Benjamin"), a nickname, or one starting the other ("Eliza", "Elizabeth"). */
export function sameFirstName(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [firstsOf(nameParts(a)), firstsOf(nameParts(b))];
  return x.some((p) => y.some((q) => sameFirst(p, q) || (Math.min(p.length, q.length) >= 3 && (p.startsWith(q) || q.startsWith(p)))));
}

/** Edits between two words, stopped above `max`. */
function editsWithin(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...next) > max) return false;
    row = next;
  }
  return row[b.length]! <= max;
}

/**
 * A first name spelled another way (one letter apart, both of 4 letters or more): "Aron" and "Aaron",
 * "Markos" and "Marcos", "Sergei" and "Sergey". Only ever a possible match.
 */
export function nearFirstName(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [firstsOf(nameParts(a)), firstsOf(nameParts(b))];
  return x.some((p) => y.some((q) => p.length >= 4 && q.length >= 4 && p !== q && editsWithin(p, q, 1)));
}

/** Two letters changed places ("Micheal", "Michael"). */
const swapped = (a: string, b: string) => {
  const i = [...a].findIndex((letter, at) => letter !== b[at]);
  return a.length === b.length && i >= 0 && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
};

/** A letter written once or twice ("Phillip", "Philip"). */
const undoubled = (word: string) => word.replace(/(.)\1+/g, '$1');

/**
 * One word that is a full name's last name, or either name mistyped (2026-12-29: a review's "Cresi" for Michael Cresci).
 * A last name may be one letter off inside the word; a first name only by swapped or doubled letters, since "Maria"
 * and "Marina", "Karen" and "Karin" are two people.
 */
export function halfOrTypo(word: string, full: string): boolean {
  const [one, name] = [nameParts(word), nameParts(full)];
  if (!one.first || one.last || !name.first || !name.last || isInitial(name.last)) return false;
  const w = squash(one.first);
  const [first, last] = [squash(name.first), squash(name.last)];
  if (w.length >= 4 && w === last) return true;
  const typo = (other: string) => w.length >= 5 && other.length >= 5 && w !== other && (swapped(w, other) || undoubled(w) === undoubled(other));
  return typo(first) || typo(last) || (w.length >= 5 && last.length >= 5 && w[0] === last[0] && w.at(-1) === last.at(-1) && editsWithin(w, last, 1));
}

/** The same person's name, or one shown with an initial ("Robin S." fits "Robin Sisk"). */
export function fitsName(a: string, b: string | null | undefined): boolean {
  if (!b) return false;
  if (sameName(a, b)) return true;
  const [x, y] = [nameParts(a), nameParts(b)];
  if (!x.first || !y.first || !x.last || !y.last || !firstFits(x, y)) return false;
  const [ix, iy] = [isInitial(x.last), isInitial(y.last)];
  if (ix === iy) return false;
  const [initial, other] = ix ? [x.last, y] : [y.last, x];
  const letter = squash(initial)[0];
  return Boolean(letter) && surnamesOf(other).some((w) => w[0] === letter);
}

/** A first and a last name ("Robin S." too). */
export const isFullName = (name: string | null | undefined): name is string => {
  const p = nameParts(name);
  return Boolean(p.first && p.last);
};

/** One person's full name: not one shown with an initial ("Robin S."), not two people ("Jorge and Carlos"). */
export const wholeName = (name: string | null | undefined): name is string => {
  const p = nameParts(name);
  return Boolean(p.first && p.last && !isInitial(p.last)) && !/\s(?:and|&|y|et|und)\s/i.test(name ?? '');
};

/**
 * A full name as Prospeo may list it: as written (without a title or nickname), the first and last name
 * only, by the nickname, and with the formal first name ("Mike Lancia" → "Michael Lancia") or the usual
 * short one. At most 5.
 */
export function nameForms(name: string): string[] {
  const p = nameParts(name);
  if (!p.first || !p.last) return [name.trim()].filter(Boolean);
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const forms = [p.clean, `${p.first} ${p.last}`];
  if (p.nick) forms.push(`${p.nick} ${p.last}`);
  for (const given of [p.first, p.nick]) {
    const key = squash(given);
    if (!key) continue;
    for (const other of [...(FORMAL.get(key) ?? []), ...(SHORT_FORMS[key] ?? []).slice(0, 1)]) forms.push(`${cap(other)} ${p.last}`);
  }
  return [...new Set(forms)].slice(0, 5);
}

/**
 * The card's name is a short form of this full name, so the full name may replace it: one word that
 * starts or ends it ("Ab" → "Abby Harris", "Berlin" → "Daniel Berlin"), or the same name with an initial.
 */
export function shortFormOf(short: string | null, full: string): boolean {
  const b = nameParts(full);
  if (!b.first || !b.last || full.trim().length <= (short ?? '').trim().length) return false;
  const a = nameParts(short);
  if (!a.first) return true;
  if (!a.last) {
    const word = squash(a.first);
    const firsts = firstsOf(b);
    return firsts.some((f) => sameFirst(word, f) || (word.length >= 2 && f.startsWith(word))) || lastsOf(b).includes(word);
  }
  return fitsName(short!, full);
}

/** Credentials and words in a LinkedIn address that are no name ("jorge-conde-berrocal-mba-cissp"). */
const NOT_NAME = /^(?:mba|cpa|cfa|pmp|cissp|phd|md|dr|mr|ms|ceo|cto|coo|cfo|official|real|the|hq|pro)$/;

/**
 * The full name a LinkedIn address spells, with dashes: "elizabeth-earley-ab27622a" → "Elizabeth Earley",
 * "jorge-conde-berrocal-mba-cissp-2546805" → "Jorge Conde Berrocal". Null: no such name in it
 * ("rolandosaavedra", "realmattschmitt").
 */
export function nameFromLinkedin(url: string | null | undefined): string | null {
  const slug = /linkedin\.com\/in\/([^/?#]+)/i.exec(url ?? '')?.[1];
  if (!slug) return null;
  let text = slug;
  try {
    text = decodeURIComponent(slug);
  } catch {
    // Kept as written.
  }
  const words = text
    .toLowerCase()
    .split(/[-_.]+/)
    .filter((w) => /^\p{L}{2,}$/u.test(w) && !NOT_NAME.test(w));
  if (words.length < 2) return null;
  return words
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * The name is in a LinkedIn address: the last name, and the first name, the nickname or the initials
 * ("mike-wang-17320221" is 'Xinguo "Mike" Wang''s; "emmhyder" is E M Moinuddin Hyder's).
 */
export function nameInAddress(name: string, address: string): boolean {
  const p = nameParts(name);
  const at = squash(address);
  const lastWords = p.last?.split(/\s+/) ?? [];
  const last = squash(lastWords.at(-1));
  if (last.length < 2 || !at.includes(last)) return false;
  // The words before the last name, in order: their initials with the last name ("emm" + "hyder").
  const given = p.clean.split(/\s+/).slice(0, -lastWords.length);
  const initials = given.map((w) => squash(w)[0] ?? '').join('');
  return (
    firstsOf(p).some((f) => f.length >= 2 && at.includes(f)) ||
    given.some((g) => !isParticle(g) && squash(g).length >= 3 && at.includes(squash(g))) ||
    (initials.length > 0 && at.includes(`${initials}${last}`))
  );
}
