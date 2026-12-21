import { describe, expect, it } from 'vitest';
import { parseCookies } from './cookies';

describe('parseCookies', () => {
  it('returns an empty object for a missing header', () => {
    expect(parseCookies(undefined)).toEqual({});
  });

  it('splits pairs and trims whitespace', () => {
    expect(parseCookies('a=1; b=2')).toEqual({ a: '1', b: '2' });
    expect(parseCookies(' a = 1 ;  b=2 ')).toEqual({ a: '1', b: '2' });
  });

  it('keeps values containing = and empty values', () => {
    expect(parseCookies('token=abc=def')).toEqual({ token: 'abc=def' });
    expect(parseCookies('empty=')).toEqual({ empty: '' });
  });

  it('skips junk: no =, empty name, lone semicolons', () => {
    expect(parseCookies('novalue; ; =value')).toEqual({});
  });
});
