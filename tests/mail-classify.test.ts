import { describe, expect, it } from 'vitest';
import { classify, extractCode, extractLink } from '../src/mail/classify.js';
import { bestBid, type BidCandidate } from '../src/mail/match.js';

const mail = (subject: string, body: string, fromName = 'Acme Recruiting', fromAddress = 'no-reply@us.greenhouse-mail.io') => ({
  subject,
  body,
  fromName,
  fromAddress,
});

describe('mail: codes and links', () => {
  it('finds Greenhouse security codes', () => {
    const result = classify(
      mail(
        'Security code for your application to Acme',
        'Hi Andrew,\n\nCopy and paste this code into the security code field on your application:\n\naB3dE9fG\n\nAfter you enter the code, resubmit your application.',
      ),
    );
    expect(result.kind).toBe('code');
    expect(result.code).toBe('aB3dE9fG');
  });

  it('finds a "your code is" number', () => {
    expect(extractCode('Your verification code is 482913. It expires in 10 minutes.')).toBe('482913');
    expect(classify(mail('Verify your email', 'Your one-time passcode: 771204')).code).toBe('771204');
    expect(extractCode('Use 553311 is your sign-in code', '')).toBe('553311');
  });

  it('does not take a year or a word for a code', () => {
    expect(extractCode('Your code is below\n\n© 2026 Workday\n\n918273')).toBe('918273');
  });

  it('finds the link in an account check', () => {
    const body = 'Please verify your email address to activate your candidate account.\nhttps://acme.wd5.myworkdayjobs.com/en-US/careers/activate/abc123token\nThanks';
    const result = classify(mail('Verify your candidate account', body, 'Acme', 'acme@myworkday.com'));
    expect(result.kind).toBe('code');
    expect(result.link).toBe('https://acme.wd5.myworkdayjobs.com/en-US/careers/activate/abc123token');
    expect(extractLink('see https://acme.com/careers and https://x.io/verify?token=1.')).toBe('https://x.io/verify?token=1');
  });
});

describe('mail: replies to applications', () => {
  it('rejections', () => {
    const samples = [
      'Thank you for your interest in the Senior Engineer role at Acme. After careful consideration, we have decided to move forward with other candidates whose experience more closely matches our needs.',
      'Unfortunately, we will not be moving forward with your application at this time.',
      'We regret to inform you that the position has been filled.',
      'Thanks for applying to Acme. We have decided to pursue other candidates for this role.',
      'Your application for Data Engineer is no longer under consideration.',
    ];
    for (const body of samples) expect(classify(mail('Your application to Acme', body)).kind, body).toBe('rejection');
  });

  it('next steps', () => {
    const samples = [
      'Hi Andrew, thanks for applying to Acme! We would like to schedule a 30-minute phone screen with you. Please let me know your availability this week.',
      "I'd love to set up a call to talk about the Backend Engineer position. You can pick a time here: https://calendly.com/jane-acme/30min",
      'Congratulations! We are pleased to invite you to complete the online assessment for the Software Engineer role on HackerRank.',
      'We would like to invite you to an interview for the Platform Engineer position.',
    ];
    for (const body of samples) expect(classify(mail('Next steps with Acme', body)).kind, body).toBe('next_step');
  });

  it('the auto-reply is not a next step', () => {
    const body =
      'Thank you for applying to the Senior Engineer position at Acme. We have received your application. Our team will review your qualifications, and if your experience matches our needs, we will reach out to schedule an interview.';
    expect(classify(mail('Thank you for applying', body)).kind).toBe('received');
  });

  it('job alerts and unrelated mail are left alone', () => {
    expect(classify(mail('10 new jobs for you', 'Senior Engineer at Acme — apply now', 'LinkedIn', 'jobalerts-noreply@linkedin.com')).kind).toBe('other');
    expect(classify(mail('Your order shipped', 'Unfortunately your package is delayed.', 'Shop', 'orders@shop.com')).kind).toBe('other');
  });
});

describe('mail: which application', () => {
  const bids: BidCandidate[] = [
    { id: 'a', company: 'Acme Inc.', role: 'Senior Backend Engineer', otherNames: [], at: new Date('2026-11-20') },
    { id: 'b', company: 'Acme', role: 'Data Engineer', otherNames: [], at: new Date('2026-11-25') },
    { id: 'c', company: 'HP', role: 'Software Engineer', otherNames: [], at: new Date('2026-11-25') },
    { id: 'd', company: 'TEKsystems', role: 'Java Developer', otherNames: ['Bank of Nowhere'], at: new Date('2026-11-10') },
  ];

  it('by the company, and the role for a tie', () => {
    const found = bestBid(mail('Your application to Acme', 'Thanks for applying for Senior Backend Engineer at Acme.'), bids);
    expect(found?.bid.id).toBe('a');
  });

  it('a short name only as a whole word', () => {
    expect(bestBid(mail('Your order', 'Visit our shop today', 'Shop', 'x@shop.com'), bids)).toBeNull();
    expect(bestBid(mail('HP interview', 'Hello from HP talent team', 'HP Careers', 'careers@hp.com'), bids)?.bid.id).toBe('c');
  });

  it("by a recruiter job's client", () => {
    expect(bestBid(mail('Java role', 'The Bank of Nowhere team would like to meet you.', 'Jane', 'jane@gmail.com'), bids)?.bid.id).toBe('d');
  });
});
