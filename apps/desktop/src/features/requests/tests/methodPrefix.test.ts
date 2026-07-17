import { describe, expect, it } from 'vitest';
import { splitMethodPrefix } from '../methodPrefix';

describe('splitMethodPrefix', () => {
  it('splits a leading method from a URL', () => {
    expect(splitMethodPrefix('GET https://httpbin.org/get')).toEqual({
      method: 'GET',
      url: 'https://httpbin.org/get',
    });
    expect(splitMethodPrefix('POST http://localhost:3000/users')).toEqual({
      method: 'POST',
      url: 'http://localhost:3000/users',
    });
  });

  it('is case-insensitive and normalizes the method', () => {
    expect(splitMethodPrefix('delete https://api.example.com/1')).toEqual({
      method: 'DELETE',
      url: 'https://api.example.com/1',
    });
  });

  it('works with scheme-less hosts and templates (the URL hint handles the rest)', () => {
    expect(splitMethodPrefix('GET httpbin.org/get')).toEqual({
      method: 'GET',
      url: 'httpbin.org/get',
    });
    expect(splitMethodPrefix('POST {{base_url}}/users')).toEqual({
      method: 'POST',
      url: '{{base_url}}/users',
    });
  });

  it('leaves plain URLs and templates untouched', () => {
    expect(splitMethodPrefix('https://httpbin.org/get')).toBeNull();
    expect(splitMethodPrefix('{{base_url}}/users')).toBeNull();
    expect(splitMethodPrefix('')).toBeNull();
  });

  it('does not treat prose as a method prefix (method words are English verbs)', () => {
    expect(splitMethodPrefix('GET the data from the API')).toBeNull();
    expect(splitMethodPrefix('POST a comment')).toBeNull();
    expect(splitMethodPrefix('DELETE this later')).toBeNull();
  });

  it('does not fire until a URL actually follows the method', () => {
    expect(splitMethodPrefix('GET')).toBeNull();
    expect(splitMethodPrefix('GET ')).toBeNull();
  });

  it('ignores unknown methods', () => {
    expect(splitMethodPrefix('FETCH https://api.example.com')).toBeNull();
  });
});
