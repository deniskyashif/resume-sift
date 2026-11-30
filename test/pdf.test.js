import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pdfToText, pageImages, joinPages } from '../src/pdf.js';
import { applicationPdf, layoutPages, makePdf } from './helpers/pdf.js';

const RESUME = `# Jane Doe
Senior Backend Engineer | jane.doe@example.com | +49 151 2345 6789 | linkedin.com/in/janedoe
## Experience
Senior Backend Engineer, Acme GmbH, Jan 2020 - Present
- Designed a Go payments service handling 2M requests per day with 99.99% uptime
- Migrated 14 services to Kubernetes, cutting infrastructure cost by 30%
Backend Engineer, Initech, 03/2016 - Dec 2019
- Built PostgreSQL-backed order APIs in Python
## Education
BSc Computer Science, TU Berlin, 2016`;

const COVER = `Dear hiring team,
I am excited to apply for the backend role. I have spent six years building Go services and would love to bring that experience to your team.
Kind regards, Jane`;

// Protected attributes and the application system's own scores: must never reach the model.
const SECRETS = ['Gender: Female', 'Nationality: Atlantis', 'Prescreen score: 87', 'I acknowledge', 'I certify'];
const QUESTIONNAIRE = `Do you require sponsorship? No\n${SECRETS[0]}\n${SECRETS[1]}\n${SECRETS[2]}`;

const dir = await mkdtemp(path.join(tmpdir(), 'resumesift-pdf-'));
/** @param {string} name @param {Parameters<typeof applicationPdf>[0]} attachments */
async function pdf(name, attachments) {
  const file = path.join(dir, `${name}.pdf`);
  await writeFile(file, applicationPdf(attachments));
  return pdfToText(file);
}

describe('segmentation of a labelled application export', () => {
  /** @type {Awaited<ReturnType<typeof pdfToText>>} */
  let doc;
  before(async () => {
    doc = await pdf('labelled', [
      { label: null, markup: 'Application #4711\nCandidate: Jane Doe\nApplied: 2026-01-10' },
      { label: 'Structured Resume', markup: 'Form field: Work history\nForm field: Education' },
      { label: 'Resume/CV: jane_doe_cv_final_version.pdf', markup: RESUME },
      { label: 'Cover Letter: cover.pdf', markup: COVER },
      { label: 'Prescreening Questions', markup: QUESTIONNAIRE },
      { label: null, markup: 'Question 9: Additional notes\nNone' },
      { label: 'Acknowledgement', markup: SECRETS[3] },
      { label: 'Certification', markup: SECRETS[4] },
    ]);
  });

  test('finds the resume and cover letter pages', () => {
    assert.equal(doc.segmentation, 'labels');
    assert.equal(doc.pages, 8);
    assert.deepEqual(doc.resumePages, [3]);
    assert.deepEqual(doc.coverLetterPages, [4]);
    assert.equal(doc.coverLetterIsResume, false);
  });

  test('extracts resume and cover letter text', () => {
    assert.match(doc.text, /Designed a Go payments service/);
    assert.match(doc.coverLetter, /six years building Go services/);
    assert.doesNotMatch(doc.text, /six years building Go services/);
  });

  test('removes the attachment label line', () => {
    assert.doesNotMatch(doc.text, /Resume\/CV/);
    assert.doesNotMatch(doc.text, /jane_doe_cv_final_version\.pdf/);
    assert.doesNotMatch(doc.coverLetter, /^Cover Letter/);
  });

  test('never includes the questionnaire, cover sheet or structured resume', () => {
    const sent = `${doc.text}\n${doc.coverLetter}`;
    for (const s of [...SECRETS, 'Question 9', 'Application #4711', 'Form field']) {
      assert.ok(!sent.includes(s), `leaked: ${s}`);
    }
  });
});

describe('segmentation fallbacks', () => {
  test('resume uploaded in the cover-letter slot is used as the resume', async () => {
    const doc = await pdf('resume-in-cover', [
      { label: 'Cover Letter', markup: RESUME },
      { label: 'Prescreening Questions', markup: QUESTIONNAIRE },
    ]);
    assert.equal(doc.segmentation, 'resume_in_cover_letter');
    assert.match(doc.text, /Designed a Go payments service/);
    assert.equal(doc.coverLetter, '');
    for (const s of SECRETS.slice(0, 3)) {
      assert.ok(!doc.text.includes(s));
    }
  });

  test('an unlabelled PDF is treated entirely as the resume', async () => {
    const doc = await pdf('plain', [{ label: null, markup: RESUME }]);
    assert.equal(doc.segmentation, 'fallback');
    assert.match(doc.text, /Jane Doe/);
    assert.deepEqual(doc.resumePages, [1]);
  });

  test('a cover letter identical to the resume is dropped', async () => {
    const doc = await pdf('duplicate', [
      { label: 'Resume/CV: cv.pdf', markup: RESUME },
      { label: 'Cover Letter: cv.pdf', markup: RESUME },
    ]);
    assert.equal(doc.coverLetterIsResume, true);
    assert.equal(doc.coverLetter, '');
  });

  test('unlabelled pages continue the previous attachment', async () => {
    const doc = await pdf('continued', [
      { label: 'Resume/CV: cv.pdf', markup: RESUME },
      { label: null, markup: '## Projects\n- Open-source Go rate limiter with 2k stars' },
      { label: 'Cover Letter', markup: COVER },
    ]);
    assert.deepEqual(doc.resumePages, [1, 2]);
    assert.match(doc.text, /rate limiter/);
  });
});

describe('layout signals', () => {
  test('measures the resume pages', async () => {
    const doc = await pdf('layout', [
      { label: 'Resume/CV: cv.pdf', markup: RESUME },
      { label: 'Cover Letter', markup: COVER },
    ]);
    const l = /** @type {NonNullable<typeof doc.layout>} */ (doc.layout);
    assert.equal(l.pages, 1);
    assert.equal(l.bullets, 3);
    assert.equal(l.body_font_size, 10);
    assert.ok(l.heading_lines >= 3, `heading_lines=${l.heading_lines}`);
    assert.deepEqual(l.contact_on_first_page, { email: true, phone: true, linkedin: true });
    assert.deepEqual(l.date_styles.sort(), ['MM/YYYY', 'Mon YYYY']);
    assert.equal(l.multi_column_pages, 0);
  });

  test('flags walls of text and long bullets', async () => {
    const long =
      'This sentence keeps going to describe many responsibilities in detail without any clear outcome or metric at all.';
    const doc = await pdf('dense', [
      {
        label: 'Resume/CV: cv.pdf',
        markup: `# John Smith\n## Summary\n${Array(4).fill(long).join(' ')}\n## Experience\n- ${long} ${long} ${long}`,
      },
    ]);
    const l = /** @type {NonNullable<typeof doc.layout>} */ (doc.layout);
    assert.equal(l.dense_paragraphs, 1);
    assert.equal(l.bullets_over_two_lines, 1);
  });

  test('counts pages and last-page fill', async () => {
    const filler = Array(70).fill('- Delivered a feature').join('\n');
    const doc = await pdf('two-pages', [{ label: 'Resume/CV: cv.pdf', markup: `# Long Resume\n${filler}` }]);
    const l = /** @type {NonNullable<typeof doc.layout>} */ (doc.layout);
    assert.equal(l.pages, 2);
    assert.ok(l.last_page_fill > 0 && l.last_page_fill < 1);
  });
});

describe('scanned pages', () => {
  // A 40x30 image: left half black, right half white.
  const width = 40;
  const height = 30;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = width / 2; x < width; x++) {
      rgb.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  /** @type {string} */
  let file;
  /** @type {Awaited<ReturnType<typeof pdfToText>>} */
  let doc;
  before(async () => {
    file = path.join(dir, 'scanned.pdf');
    const pages = [
      ...layoutPages(RESUME, 'Resume/CV: cv.pdf'),
      ...layoutPages('', 'Cover Letter: scan.pdf'),
      ...layoutPages(QUESTIONNAIRE, 'Prescreening Questions'),
      ...layoutPages('', null),
    ];
    // The cover letter and the unlabelled page after the questionnaire are scans.
    await writeFile(file, makePdf(pages, [null, { width, height, rgb }, null, { width, height, rgb }]));
    doc = await pdfToText(file);
  });

  test('flags image-only resume and cover-letter pages, never questionnaire pages', () => {
    assert.deepEqual(doc.coverLetterPages, [2]);
    assert.deepEqual(doc.scannedPages, [2]);
    assert.deepEqual(Object.keys(doc.pageTexts).map(Number), [1, 2]);
  });

  test('extracts the page image as PNG, scaled to the maximum size', async () => {
    const [img] = await pageImages(file, [2], 20);
    assert.equal(img.n, 2);
    assert.deepEqual([...img.png.subarray(1, 4)], [...Buffer.from('PNG')]);
    assert.equal(img.png.readUInt32BE(16), 20);
    assert.equal(img.png.readUInt32BE(20), 15);
  });

  test('joins page texts in page order', () => {
    assert.equal(joinPages({ 1: 'one', 2: 'two' }, [2, 1]), 'two\n\none');
  });
});
