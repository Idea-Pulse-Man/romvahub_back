/**
 * A CV with a proposal (2026-12-23): made as Remote's Resumes are, for the job's bidder.
 *
 * The user uploads the bidder's CV once, as a Word file with places to fill (`<Summary>`, `<Skills-1>`,
 * `<Role-Bullet-1-1>`…), and writes the bidder's facts. The AI answers with a JSON of those places for the job
 * (step 6 of the proposal, `proposal.service.ts` runs it), and romva fills the Word file: no AI touches its design.
 *
 * Kept like Remote's: the JSON (the step's text) and the template version it was made with
 * (`resume_template_versions`, by hash). Word and PDF are built from them when they are downloaded or sent.
 *
 * The CV says only what the facts and the template say. An answer with a place left empty that a CV cannot do
 * without, or with a "[Verified years]" in it, is no CV: asked once more, then the run fails, saying what to add.
 */
import { createHash } from 'node:crypto';
import { BorderStyle, Document, Packer, Paragraph, TextRun } from 'docx';
import mammoth from 'mammoth';
import { BadRequestError } from '../http/errors.js';
import { prisma } from '../prisma.js';
import { parseJsonAnswer } from '../local/json-answer.js';
import { problemsForTags, tagsInTemplate } from '../local/resume-answer-check.js';
import { draftMarks } from '../maker/texts.js';
import { convertDocxToPdf } from '../resume/maker/maker.service.js';
import { mergeJsonWithTemplate } from '../resume/maker/merge.js';
import { resumeFileName } from '../resume/resume-file-name.js';
import type { SavedBidder } from './bidders.js';
import { keepTemplateVersion, templateVersion } from '../resume/store/template-versions.js';

/** The CV's row beside the proposal's steps (no card number). */
export const CV_STEP = 6;
export const CV_FACTS_MAX = 30_000;
export type CvFormat = 'pdf' | 'docx';

const keyOf = (bidder: string) => bidder.trim().toLowerCase();

/** The places of a template a CV is filled by; a Word file with none of them is no template. */
const KNOWN_TAG = /^(?:.*summary.*|(?:core-)?skill.*|role-.*|title|resume-title)$/i;

export async function cvTemplateOf(userId: string, bidder: string | null | undefined) {
  const row = await cvFactsOf(userId, bidder);
  // Only facts (the short email's CV needs no Word file, 2026-12-29): no template.
  return row?.fileName && row.sha256 ? { ...row, fileName: row.fileName, sha256: row.sha256 } : null;
}
export type CvTemplate = NonNullable<Awaited<ReturnType<typeof cvTemplateOf>>>;

/** The bidder's saved facts, with or without a Word template. */
export async function cvFactsOf(userId: string, bidder: string | null | undefined) {
  if (!bidder?.trim()) return null;
  return prisma.upworkCvTemplate.findUnique({ where: { userId_bidderKey: { userId, bidderKey: keyOf(bidder) } } });
}

function factsText(value: string): string {
  const facts = value.replace(/\r\n?/g, '\n').trim();
  if (!facts) throw new BadRequestError('Write the facts first: the CV says only what is there.');
  if (facts.length > CV_FACTS_MAX) throw new BadRequestError(`The facts are too long: ${CV_FACTS_MAX.toLocaleString('en-US')} characters at most.`);
  return facts;
}

/** Saves the bidder's facts alone; a Word template they have stays. */
export async function saveCvFacts(userId: string, bidder: string, value: string): Promise<void> {
  const facts = factsText(value);
  await prisma.upworkCvTemplate.upsert({
    where: { userId_bidderKey: { userId, bidderKey: keyOf(bidder) } },
    create: { userId, bidderKey: keyOf(bidder), bidder: bidder.trim(), facts },
    update: { facts },
  });
}

/** Saves the bidder's facts, and the template when a file is given (needed the first time). */
export async function saveCvTemplate(userId: string, bidder: string, input: { file: { name: string; bytes: Buffer } | null; facts: string }): Promise<void> {
  const facts = factsText(input.facts);
  let file: { fileName: string; sha256: string } | null = null;
  if (input.file) {
    const { name, bytes } = input.file;
    if (!/\.docx$/i.test(name)) throw new BadRequestError('The CV template must be a Word file (.docx).');
    let tags: string[];
    try {
      tags = await tagsInTemplate(bytes);
    } catch {
      throw new BadRequestError('That Word file could not be opened. Save it again as .docx and upload it.');
    }
    if (!tags.some((tag) => KNOWN_TAG.test(tag))) {
      throw new BadRequestError('This Word file has no places to fill. Write tags such as <Summary>, <Skill-Group-1>, <Skills-1>, <Role-Title-1> and <Role-Bullet-1-1> where the AI must write (Download example shows how).');
    }
    const fileName = name.replace(/^.*[/\\]/, '').slice(0, 120);
    file = { fileName, sha256: await keepTemplateVersion({ id: fileName, bytes }) };
  }
  const where = { userId_bidderKey: { userId, bidderKey: keyOf(bidder) } };
  if (file) {
    const data = { bidder: bidder.trim(), facts, ...file };
    await prisma.upworkCvTemplate.upsert({ where, create: { userId, bidderKey: keyOf(bidder), ...data }, update: data });
    return;
  }
  const { count } = await prisma.upworkCvTemplate.updateMany({ where: { userId, bidderKey: keyOf(bidder), sha256: { not: null } }, data: { facts } });
  if (!count) throw new BadRequestError('Upload the CV template (.docx) first.');
}

/** The template's bytes, by its hash. */
async function templateBytes(sha256: string): Promise<Buffer> {
  return (await templateVersion(sha256, undefined)).bytes;
}

export async function cvTemplateFile(template: CvTemplate): Promise<{ name: string; bytes: Buffer }> {
  return { name: template.fileName, bytes: await templateBytes(template.sha256) };
}

// ------------------------------------------------------------------ the question and the answer

/** romva fills these itself, from the bidder. */
const OWN_TAGS = /^name$/i;

/** The contact details a template may have a place for: <Email>, <WhatsApp>, <Date-of-Birth>… */
const DETAIL_TAGS: Array<[RegExp, (bidder: SavedBidder) => string | null | undefined]> = [
  [/^e-?mail$/, (b) => b.profile?.email],
  [/^(?:phone|mobile|telephone)(?:number)?$/, (b) => b.profile?.phone ?? b.profile?.whatsapp],
  [/^whatsapp(?:number)?$/, (b) => b.profile?.whatsapp],
  [/^address$/, (b) => b.address],
  [/^country$/, (b) => b.country],
  [/^linkedin$/, (b) => b.profile?.linkedin],
  [/^website$/, (b) => b.profile?.website],
  [/^(?:birth|birthday|birthdate|dateofbirth)$/, (b) => b.profile?.birth],
];
const tagKey = (tag: string) => tag.toLowerCase().replace(/[\s_-]+/g, '');

/** The bidder's details by place; romva fills these itself, so they are not sent to the AI. Only a saved profile's. */
export function cvDetailsOf(bidder: SavedBidder | null): CvDetails {
  if (!bidder?.profile) return {};
  return Object.fromEntries(DETAIL_TAGS.flatMap(([tag, read]) => (read(bidder) ? [[tag.source, read(bidder)!]] : [])));
}
export type CvDetails = Record<string, string>;

const detailFor = (tag: string, details: CvDetails | undefined): string | null => {
  const found = DETAIL_TAGS.find(([known]) => known.test(tagKey(tag)));
  return (found && details?.[found[0].source]) ?? null;
};

/** The keys the AI fills: the template's places, with un-numbered skill lines as numbered ones. */
function keysFor(tags: string[], details: CvDetails): string[] {
  const keys = tags.filter((tag) => !OWN_TAGS.test(tag) && !detailFor(tag, details)).flatMap((tag) => (/^skill-groups?$/i.test(tag) ? ['Skill-Group-1'] : /^skills$/i.test(tag) ? ['Skills-1'] : [tag]));
  return [...new Set(keys)];
}

export async function cvQuestion(template: CvTemplate, job: { title: string; description: string; skills: string[] }, details: CvDetails = {}): Promise<string> {
  const bytes = await templateBytes(template.sha256);
  const [tags, { value }] = await Promise.all([tagsInTemplate(bytes), mammoth.extractRawText({ buffer: bytes })]);
  const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
  return [
    `Fill in the CV of ${template.bidder} for the job below.`,
    [
      'Rules:',
      '- Use only what MY FACTS and THE CV TEMPLATE say. Choose and word it for this job: put first what the job asks for.',
      '- Never invent or change an employer, job title, date, number of years, project, product version, figure, degree or certificate.',
      '- When the facts do not say something, leave it out of the sentence. No placeholders such as "[Verified years]" or "X%", and no notes to me.',
      '- A key the facts have nothing for: "" (an empty text).',
      '- Skill-Group-N is the name of a group of skills, Skills-N its skills with commas between them. Role-…-1 is the first job in the template, Role-…-2 the second. Each Role-Bullet is one sentence.',
      '- Plain text in the values: no bullet signs, no markdown.',
    ].join('\n'),
    `Answer with one JSON object in a \`\`\`json code block, between a line ===BEGIN=== and a line ===END===, nothing else. Exactly these keys, each with a text:\n${JSON.stringify(keysFor(tags, details))}`,
    `### MY FACTS\n${template.facts}`,
    `### THE CV TEMPLATE (each <…> is a place your key of that name fills; the rest is printed as it is)\n${cut(value.replace(/\n{3,}/g, '\n\n').trim(), 20_000)}`,
    `### THE JOB\n${job.title}\n\n${cut(job.description, 20_000)}${job.skills.length ? `\n\nSkills: ${job.skills.join(', ')}` : ''}`,
  ].join('\n\n');
}

/** An AI's answer: the CV's JSON (`text`), or why it is no CV (`problems`). */
export async function readCvAnswer(answer: string, sha256: string): Promise<{ text: string; problems: string[] }> {
  let body = String(answer ?? '');
  const begin = /={2,}\s*BEGIN\s*={2,}/i.exec(body);
  if (begin) body = body.slice(begin.index + begin[0].length);
  const end = /={2,}\s*END\s*={2,}/i.exec(body);
  if (end) body = body.slice(0, end.index);
  let json: object;
  try {
    json = parseJsonAnswer(body) as object;
  } catch {
    return { text: '', problems: ['the answer was not the JSON asked for'] };
  }
  const text = JSON.stringify(json);
  const problems = problemsForTags(await tagsInTemplate(await templateBytes(sha256)), json, { fallbackCompanies: [] });
  const marks = draftMarks(text);
  if (marks.length) problems.push(`it still has places to fill in: ${marks.join(', ')}`);
  return problems.length ? { text: '', problems } : { text, problems };
}

/** Said under the question when it is asked once more. */
export const cvAgain = (problems: string[]) =>
  [
    'Your answer before could not be used:',
    ...problems.map((problem) => `- ${problem}`),
    'Write the whole JSON again. Fill these from MY FACTS and the template; do not invent anything.',
  ].join('\n');

export const cvFailed = (problems: string[]) => `The CV is not complete: ${problems.join('; ')}. Add it to the facts (Template and facts), then generate again.`.slice(0, 600);

// ------------------------------------------------------------------ the files

/** All a CV is built from: kept with a queued email, so what was queued is what goes. */
export interface CvBuild {
  json: string;
  sha256: string;
  name: string;
  /** The bidder's contact details, for a template with places for them. */
  details?: CvDetails;
}

const detailsIn = (value: unknown): CvDetails =>
  value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter((one): one is [string, string] => typeof one[1] === 'string')) : {};

export function cvBuildOf(value: unknown): CvBuild | null {
  const row = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  return row && typeof row['json'] === 'string' && typeof row['sha256'] === 'string' && typeof row['name'] === 'string'
    ? { json: row['json'], sha256: row['sha256'], name: row['name'], details: detailsIn(row['details']) }
    : null;
}

const TYPES: Record<CvFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** The last files made: opened, then sent, the PDF is printed once. */
const made = new Map<string, Buffer>();
const MADE_MAX = 10;

export function cvFileName(name: string, format: CvFormat): string {
  return resumeFileName({ firstName: name, lastName: 'CV', extension: format });
}

export async function cvFile(build: CvBuild, format: CvFormat): Promise<{ filename: string; content: Buffer; contentType: string }> {
  const key = createHash('sha1').update(JSON.stringify([build.json, build.sha256, build.name, build.details ?? {}, format])).digest('hex');
  let content = made.get(key);
  if (!content) {
    const bytes = await templateBytes(build.sha256);
    const own = (await tagsInTemplate(bytes)).flatMap((tag) => (detailFor(tag, build.details) ? [[tag, detailFor(tag, build.details)]] : []));
    const { docx } = await mergeJsonWithTemplate(bytes, { ...(JSON.parse(build.json) as object), ...Object.fromEntries(own), name: build.name });
    content = format === 'pdf' ? await convertDocxToPdf(docx) : docx;
    made.set(key, content);
    if (made.size > MADE_MAX) made.delete(made.keys().next().value!);
  }
  return { filename: cvFileName(build.name, format), content, contentType: TYPES[format] };
}

/** "Download example": a plain CV with the tags in it, to change to one's own. */
export async function exampleTemplate(): Promise<Buffer> {
  const line = (text: string, more: { bold?: boolean; size?: number } = {}) => new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text, size: more.size ?? 21, bold: more.bold ?? false })] });
  const heading = (text: string) =>
    new Paragraph({ spacing: { before: 220, after: 80 }, border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 2 } }, children: [new TextRun({ text, bold: true, size: 23 })] });
  const job = (n: number, bullets: number) => [
    line(`Company ${n} (write the real name)  |  <Role-Title-${n}>  |  MM/YYYY – MM/YYYY`, { bold: true }),
    ...Array.from({ length: bullets }, (_, i) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 40 }, children: [new TextRun({ text: `<Role-Bullet-${n}-${i + 1}>`, size: 21 })] })),
  ];
  const doc = new Document({
    styles: { default: { document: { run: { font: 'Calibri' } } } },
    sections: [
      {
        properties: { page: { margin: { top: 900, bottom: 900, left: 1000, right: 1000 } } },
        children: [
          line('<Name>', { bold: true, size: 36 }),
          line('City, Country  •  phone  •  email  •  LinkedIn'),
          heading('SUMMARY'),
          line('<Summary>'),
          heading('SKILLS'),
          ...[1, 2, 3, 4].map((n) => line(`<Skill-Group-${n}>: <Skills-${n}>`)),
          heading('EXPERIENCE'),
          ...job(1, 5),
          ...job(2, 4),
          heading('EDUCATION'),
          line('School, degree, year'),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}
