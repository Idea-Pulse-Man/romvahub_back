import { describe, expect, it } from 'vitest';
import { realLink } from '../src/local/auto-apply.routes.js';

describe('realLink (the links betaR puts in application forms)', () => {
  it('keeps a portfolio on its own domain, with or without https://', () => {
    expect(realLink('https://jonathanbai.com')).toBe('https://jonathanbai.com/');
    expect(realLink('jonathanbai.dev/')).toBe('https://jonathanbai.dev/');
    expect(realLink('https://jane.github.io')).toBe('https://jane.github.io/');
  });
  it('keeps profile pages', () => {
    expect(realLink('https://www.linkedin.com/in/jane/')).toBe('https://www.linkedin.com/in/jane/');
    expect(realLink('github.com/jane')).toBe('https://github.com/jane');
  });
  it('drops placeholders and junk', () => {
    expect(realLink('https://www.linkedin.com/')).toBe('');
    expect(realLink('https://github.com')).toBe('');
    expect(realLink('')).toBe('');
    expect(realLink(null)).toBe('');
    expect(realLink('N/A')).toBe('');
    expect(realLink('javascript:alert(1)')).toBe('');
  });
});
