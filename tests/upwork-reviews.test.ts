import { describe, expect, it } from 'vitest';
import { freelancerReviewsFromHistory, reviewsToCopy } from '../src/upwork/reviews.js';

describe('Copy reviews: the freelancers’ reviews of the client (12-10)', () => {
  it('a page’s history (the "To freelancer:" parts left out by betaU) is given as it is', () => {
    const page = 'Client’s recent history (2)\nLanding page\nRating 5 of 5\n5.0 Working with Anna was great.\nJan 2026 - Feb 2026\nBilled: $500.00';
    expect(freelancerReviewsFromHistory(page)).toBe(page);
  });

  it('the Upwork API’s history: only the freelancers’ reviews, never the client’s own of them', () => {
    const api = [
      'Client\'s recent history',
      'Theme tweak',
      'Mar 2025 - Apr 2025',
      'Thanks Dana, great to work with!',
      'To freelancer: Sam K.',
      'Sam was quick and careful.',
      'App setup',
      'Working with Dana was a pleasure.',
      'To freelancer: Ivo M.',
      'Logo',
      'May 2024',
      'No feedback given',
      'To freelancer: Lea P.',
      'Lea did a fine logo.',
    ].join('\n');
    const text = freelancerReviewsFromHistory(api)!;
    expect(text).toBe(
      'Freelancers’ reviews of the client (2)\n\nTheme tweak · Mar 2025 - Apr 2025\nFrom Sam K.\nThanks Dana, great to work with!\n\nApp setup\nFrom Ivo M.\nWorking with Dana was a pleasure.',
    );
    expect(text).not.toMatch(/quick and careful|fine logo/);
  });

  it('none written by a freelancer, or no history: nothing to copy', () => {
    expect(freelancerReviewsFromHistory('Client\'s recent history\nLogo\nNo feedback given\nTo freelancer: Lea P.\nLea did a fine logo.')).toBeNull();
    expect(freelancerReviewsFromHistory(null)).toBeNull();
    expect(freelancerReviewsFromHistory('  ')).toBeNull();
  });

  it('betaU’s own copy (2.3.1+) comes first', () => {
    expect(reviewsToCopy({ freelancerReviewText: 'Freelancers’ reviews of the client (1)', clientReviewText: 'Client’s recent history (9)' })).toBe('Freelancers’ reviews of the client (1)');
    expect(reviewsToCopy({ freelancerReviewText: null, clientReviewText: 'Client’s recent history (9)\nA\n5.0 Great.' })).toBe('Client’s recent history (9)\nA\n5.0 Great.');
    expect(reviewsToCopy({ freelancerReviewText: null, clientReviewText: null })).toBeNull();
  });
});
