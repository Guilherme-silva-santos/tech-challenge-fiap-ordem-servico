import { stripQuery } from './strip-query';

describe('stripQuery', () => {
  it.each([
    ['/a/b?numDocumento=11144477735', '/a/b'],
    ['/a?b=1?c=2', '/a'],
    ['/a', '/a'],
    ['', ''],
  ])('%s vira %s', (url, expected) => expect(stripQuery(url)).toBe(expected));
});
