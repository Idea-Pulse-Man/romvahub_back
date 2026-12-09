import { squash } from './contact-text.js';

/**
 * A country as one code (ISO 3166-1 alpha-2), however it is written: Upwork gives "United States", "USA"
 * or "GBR" (three letters), Prospeo "United Kingdom". Real jobs, 2026-12-09: clients in "GBR", "AUS",
 * "POL" and "CAN" were taken for another country than Prospeo's "United Kingdom", "Australia", "Poland"
 * and "Canada", so a person there was "abroad".
 */

// Every ISO 3166-1 country: its three letters, then its two (Kosovo's XKX/XK, in common use).
const PAIRS = `AFGAF ALAAX ALBAL DZADZ ASMAS ANDAD AGOAO AIAAI ATAAQ ATGAG ARGAR ARMAM ABWAW AUSAU AUTAT AZEAZ
BHSBS BHRBH BGDBD BRBBB BLRBY BELBE BLZBZ BENBJ BMUBM BTNBT BOLBO BESBQ BIHBA BWABW BVTBV BRABR IOTIO BRNBN
BGRBG BFABF BDIBI CPVCV KHMKH CMRCM CANCA CYMKY CAFCF TCDTD CHLCL CHNCN CXRCX CCKCC COLCO COMKM COGCG CODCD
COKCK CRICR CIVCI HRVHR CUBCU CUWCW CYPCY CZECZ DNKDK DJIDJ DMADM DOMDO ECUEC EGYEG SLVSV GNQGQ ERIER ESTEE
SWZSZ ETHET FLKFK FROFO FJIFJ FINFI FRAFR GUFGF PYFPF ATFTF GABGA GMBGM GEOGE DEUDE GHAGH GIBGI GRCGR GRLGL
GRDGD GLPGP GUMGU GTMGT GGYGG GINGN GNBGW GUYGY HTIHT HMDHM VATVA HNDHN HKGHK HUNHU ISLIS INDIN IDNID IRNIR
IRQIQ IRLIE IMNIM ISRIL ITAIT JAMJM JPNJP JEYJE JORJO KAZKZ KENKE KIRKI PRKKP KORKR KWTKW KGZKG LAOLA LVALV
LBNLB LSOLS LBRLR LBYLY LIELI LTULT LUXLU MACMO MDGMG MWIMW MYSMY MDVMV MLIML MLTMT MHLMH MTQMQ MRTMR MUSMU
MYTYT MEXMX FSMFM MDAMD MCOMC MNGMN MNEME MSRMS MARMA MOZMZ MMRMM NAMNA NRUNR NPLNP NLDNL NCLNC NZLNZ NICNI
NERNE NGANG NIUNU NFKNF MKDMK MNPMP NORNO OMNOM PAKPK PLWPW PSEPS PANPA PNGPG PRYPY PERPE PHLPH PCNPN POLPL
PRTPT PRIPR QATQA REURE ROURO RUSRU RWARW BLMBL SHNSH KNAKN LCALC MAFMF SPMPM VCTVC WSMWS SMRSM STPST SAUSA
SENSN SRBRS SYCSC SLESL SGPSG SXMSX SVKSK SVNSI SLBSB SOMSO ZAFZA SGSGS SSDSS ESPES LKALK SDNSD SURSR SJMSJ
SWESE CHECH SYRSY TWNTW TJKTJ TZATZ THATH TLSTL TGOTG TKLTK TONTO TTOTT TUNTN TURTR TKMTM TCATC TUVTV UGAUG
UKRUA AREAE GBRGB USAUS UMIUM URYUY UZBUZ VUTVU VENVE VNMVN VGBVG VIRVI WLFWF ESHEH YEMYE ZMBZM ZWEZW XKXXK`;

/** Other ways the countries are written (the English names come from the system's own list). */
const OTHER_NAMES: Record<string, string[]> = {
  US: ['United States of America', 'America', 'U.S.', 'U.S.A.'],
  GB: ['UK', 'U.K.', 'Great Britain', 'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  AE: ['UAE', 'U.A.E.', 'U Arab', 'U Arab Emirates', 'Emirates'],
  NL: ['Holland'],
  MK: ['Macedonia', 'Republic of North Macedonia'],
  CZ: ['Czech Republic', 'Czechia'],
  TR: ['Turkey', 'Türkiye'],
  RU: ['Russian Federation'],
  KR: ['Korea', 'Republic of Korea', 'Korea, Republic of'],
  KP: ["Democratic People's Republic of Korea"],
  VN: ['Viet Nam'],
  LA: ['Lao PDR', "Lao People's Democratic Republic"],
  IR: ['Islamic Republic of Iran', 'Iran, Islamic Republic of'],
  SY: ['Syrian Arab Republic'],
  MD: ['Republic of Moldova', 'Moldova, Republic of'],
  TZ: ['United Republic of Tanzania', 'Tanzania, United Republic of'],
  VE: ['Bolivarian Republic of Venezuela'],
  BO: ['Plurinational State of Bolivia'],
  SZ: ['Swaziland'],
  CV: ['Cabo Verde'],
  TL: ['East Timor'],
  CI: ['Ivory Coast'],
  MM: ['Myanmar', 'Burma'],
  HK: ['Hong Kong'],
  MO: ['Macau', 'Macao'],
  PS: ['Palestine', 'State of Palestine'],
  CD: ['Democratic Republic of the Congo', 'DR Congo', 'DRC', 'Congo, Democratic Republic of the'],
  CG: ['Republic of the Congo', 'Congo'],
  VA: ['Holy See', 'Vatican'],
  TW: ['Taiwan, Province of China'],
  BA: ['Bosnia'],
};

/** A country's name as one key: "St. Kitts & Nevis" and "Saint Kitts and Nevis" are one. */
const nameKey = (text: string) =>
  squash(text.replace(/&/g, ' ').replace(/\bsaint\b/gi, 'st').replace(/\b(?:and|the|of)\b/gi, ' '));

const BY_ALPHA3 = new Map<string, string>();
for (const pair of PAIRS.split(/\s+/)) BY_ALPHA3.set(pair.slice(0, 3), pair.slice(3));
const ALPHA2 = new Set(BY_ALPHA3.values());

const BY_NAME = new Map<string, string>();
const english = new Intl.DisplayNames(['en'], { type: 'region' });
for (const code of ALPHA2) {
  const name = english.of(code);
  if (name && name !== code) BY_NAME.set(nameKey(name), code);
}
for (const [code, names] of Object.entries(OTHER_NAMES)) for (const name of names) BY_NAME.set(nameKey(name), code);

/** The country's two letters ("GB" for "GBR", "UK" or "United Kingdom"); null: not a country known here. */
export function countryCode(text: string | null | undefined): string | null {
  const raw = (text ?? '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) return upper === 'UK' ? 'GB' : ALPHA2.has(upper) ? upper : null;
  if (/^[A-Z]{3}$/.test(upper) && BY_ALPHA3.has(upper)) return BY_ALPHA3.get(upper)!;
  return BY_NAME.get(nameKey(raw)) ?? null;
}
