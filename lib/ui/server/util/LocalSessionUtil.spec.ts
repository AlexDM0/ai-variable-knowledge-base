import { describe, expect, test } from 'bun:test';
import { LocalSessionUtil }       from './LocalSessionUtil';

const {
  bootstrapTokenOfferedIn,
  bootstrapUrlFor,
  declaresJsonBody,
  originIsThisServer,
  portScopedCookieName,
  readSessionCookieValues,
  sessionCookieHeaderValue,
  tokensMatch,
} = LocalSessionUtil;

describe('tokensMatch', () => {
  test('accepts an exact match and refuses any difference', () => {
    expect(tokensMatch('37e4b0d2-0000-4000-8000-000000000000', '37e4b0d2-0000-4000-8000-000000000000')).toBe(true);
    expect(tokensMatch('37e4b0d2-0000-4000-8000-000000000000', '37e4b0d2-0000-4000-8000-000000000001')).toBe(false);
    expect(tokensMatch('a', 'b')).toBe(false);
  });

  test('is length-safe: a shorter or longer candidate is refused rather than read past', () => {
    expect(tokensMatch('', 'expected')).toBe(false);
    expect(tokensMatch('expected', '')).toBe(false);
    expect(tokensMatch('expecte', 'expected')).toBe(false);
    expect(tokensMatch('expectedd', 'expected')).toBe(false);
  });

  test('two empty strings match, which is why a caller checks for an empty credential itself', () => {
    expect(tokensMatch('', '')).toBe(true);
  });

  test('is constant-time in shape: every character of an equal-length candidate is compared', () => {
    // Not a timing measurement: a mismatch in the last character is refused just as one in the first.
    expect(tokensMatch('Xbcdefgh', 'abcdefgh')).toBe(false);
    expect(tokensMatch('abcdefgX', 'abcdefgh')).toBe(false);
    expect(tokensMatch('abcdefgh', 'abcdefgh')).toBe(true);
  });
});

describe('readSessionCookieValues', () => {
  test('reads the named cookie out of a header holding several', () => {
    expect(readSessionCookieValues('other=1; vkb_session=abc123; third=x', 'vkb_session')).toEqual(['abc123']);
  });

  test('tolerates the spacing a browser actually sends, and its absence', () => {
    expect(readSessionCookieValues('a=1;vkb_session=abc123', 'vkb_session')).toEqual(['abc123']);
    expect(readSessionCookieValues('  vkb_session = abc123  ', 'vkb_session')).toEqual(['abc123']);
  });

  test('keeps a quoted value verbatim — unquoting is the caller\'s business, not this parser\'s', () => {
    expect(readSessionCookieValues('vkb_session="abc123"', 'vkb_session')).toEqual(['"abc123"']);
  });

  test('keeps every "=" after the first, since a cookie value may contain them', () => {
    expect(readSessionCookieValues('vkb_session=abc=123=', 'vkb_session')).toEqual(['abc=123=']);
  });

  test('answers nothing for an absent header, an absent cookie and a malformed pair', () => {
    expect(readSessionCookieValues(null, 'vkb_session')).toEqual([]);
    expect(readSessionCookieValues('', 'vkb_session')).toEqual([]);
    expect(readSessionCookieValues('other=1; third=x', 'vkb_session')).toEqual([]);
    expect(readSessionCookieValues('vkb_session', 'vkb_session')).toEqual([]);
  });

  test('matches the name exactly, so one server does not read another\'s session', () => {
    // A prefix or suffix match would hand the page another loopback server's credential.
    expect(readSessionCookieValues('another_app_session=other; vkb_open_session_51234=open', 'vkb_open_session_51234')).toEqual(['open']);
    expect(readSessionCookieValues('another_app_session=other', 'vkb_open_session_51234')).toEqual([]);
    expect(readSessionCookieValues('xvkb_session=other', 'vkb_session')).toEqual([]);
    // A port that is a prefix of another is a different server, not a partial match.
    expect(readSessionCookieValues('vkb_open_session_5123=other', 'vkb_open_session_51234')).toEqual([]);
  });

  test('an empty value reads as empty rather than as absent', () => {
    expect(readSessionCookieValues('vkb_session=', 'vkb_session')).toEqual(['']);
  });

  test('a cookie planted under the same name before the real one is read as well, not instead', () => {
    // A planted cookie with a longer `Path` is sent first.
    expect(readSessionCookieValues('vkb_open_session_51234=planted; other=1; vkb_open_session_51234=real', 'vkb_open_session_51234'))
      .toEqual(['planted', 'real']);
  });
});

describe('portScopedCookieName', () => {
  test('carries the port, so two servers on one host never share a name', () => {
    expect(portScopedCookieName('vkb_open_session', 51234)).toBe('vkb_open_session_51234');
    expect(portScopedCookieName('vkb_open_session', 51234)).not.toBe(portScopedCookieName('vkb_open_session', 51235));
  });

  test('a jar holding both servers\' sessions hands each server its own', () => {
    // One browser signed in to two `vkb open` processes sends both cookies to each.
    const firstName = portScopedCookieName('vkb_open_session', 51234);
    const secondName = portScopedCookieName('vkb_open_session', 51235);
    const sharedJar = `${firstName}=first; ${secondName}=second`;
    expect(readSessionCookieValues(sharedJar, firstName)).toEqual(['first']);
    expect(readSessionCookieValues(sharedJar, secondName)).toEqual(['second']);
  });
});

describe('sessionCookieHeaderValue', () => {
  test('is HttpOnly, SameSite=Strict, path-wide, host-only and session-lifetime', () => {
    const headerValue = sessionCookieHeaderValue('vkb_session', 'abc123');
    expect(headerValue).toBe('vkb_session=abc123; Path=/; HttpOnly; SameSite=Strict');
    expect(headerValue).not.toContain('Domain');
    expect(headerValue).not.toContain('Max-Age');
    expect(headerValue).not.toContain('Expires');
    expect(headerValue).not.toContain('Secure');
  });

  test('round-trips through the reader', () => {
    const [issuedPair] = sessionCookieHeaderValue('vkb_session', 'abc123').split(';');
    expect(readSessionCookieValues(issuedPair!, 'vkb_session')).toEqual(['abc123']);
  });
});

describe('the bootstrap credential in a URL', () => {
  test('the address names loopback, the bound port and the token', () => {
    expect(bootstrapUrlFor(51234, 'abc123')).toBe('http://127.0.0.1:51234/?token=abc123');
  });

  test('the exchange can live on a pathname of its own', () => {
    expect(bootstrapUrlFor(51234, 'abc123', '/auth')).toBe('http://127.0.0.1:51234/auth?token=abc123');
    expect(bootstrapTokenOfferedIn(new URL(bootstrapUrlFor(51234, 'abc123', '/auth')))).toBe('abc123');
  });

  test('what the URL writes is what the reader takes back out', () => {
    expect(bootstrapTokenOfferedIn(new URL(bootstrapUrlFor(51234, 'abc123')))).toBe('abc123');
  });

  test('an address with no token offers none, and a bare "?token" offers an empty one', () => {
    expect(bootstrapTokenOfferedIn(new URL('http://127.0.0.1:51234/'))).toBeNull();
    expect(bootstrapTokenOfferedIn(new URL('http://127.0.0.1:51234/?other=1'))).toBeNull();
    // Empty rather than null: the caller redirects away from any offered token.
    expect(bootstrapTokenOfferedIn(new URL('http://127.0.0.1:51234/?token='))).toBe('');
  });

  test('reads the token off any path, since only the caller decides which route bootstraps', () => {
    expect(bootstrapTokenOfferedIn(new URL('http://127.0.0.1:51234/api/state?token=abc123'))).toBe('abc123');
  });
});

describe('originIsThisServer', () => {
  test('accepts both spellings of this server\'s own loopback origin', () => {
    expect(originIsThisServer('http://127.0.0.1:51234', 51234)).toBe(true);
    expect(originIsThisServer('http://localhost:51234', 51234)).toBe(true);
  });

  test('refuses another port on the same host — the case cookies cannot separate', () => {
    expect(originIsThisServer('http://127.0.0.1:51235', 51234)).toBe(false);
    expect(originIsThisServer('http://localhost:51235', 51234)).toBe(false);
  });

  test('refuses another host and another scheme', () => {
    expect(originIsThisServer('http://example.invalid', 51234)).toBe(false);
    expect(originIsThisServer('https://127.0.0.1:51234', 51234)).toBe(false);
    expect(originIsThisServer('http://127.0.0.2:51234', 51234)).toBe(false);
    expect(originIsThisServer('null', 51234)).toBe(false);
  });

  test('an absent header is not this server, and is not a refusal either', () => {
    // "No positive proof": whether that suffices is the caller's decision.
    expect(originIsThisServer(null, 51234)).toBe(false);
  });
});

describe('declaresJsonBody', () => {
  test('accepts application/json with or without parameters', () => {
    expect(declaresJsonBody('application/json')).toBe(true);
    expect(declaresJsonBody('application/json; charset=utf-8')).toBe(true);
    expect(declaresJsonBody('  APPLICATION/JSON ; charset=UTF-8')).toBe(true);
  });

  test('refuses the types a cross-site form can send, and an absent header', () => {
    expect(declaresJsonBody('text/plain')).toBe(false);
    expect(declaresJsonBody('text/plain;charset=UTF-8')).toBe(false);
    expect(declaresJsonBody('multipart/form-data; boundary=x')).toBe(false);
    expect(declaresJsonBody('application/x-www-form-urlencoded')).toBe(false);
    expect(declaresJsonBody(null)).toBe(false);
    expect(declaresJsonBody('')).toBe(false);
  });

  test('refuses a +json suffix, because nothing legitimate here sends one', () => {
    expect(declaresJsonBody('application/ld+json')).toBe(false);
    expect(declaresJsonBody('application/vnd.api+json')).toBe(false);
  });
});
