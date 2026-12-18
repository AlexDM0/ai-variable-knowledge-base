/**
 * The credential mechanics of a loopback server, as pure functions over strings; the reasoning is in
 * `lib/ui/server/OpenServer.ts`. Everything takes the caller's cookie name and port, because cookies
 * have no port scope and every server on 127.0.0.1 shares one jar.
 */

/** "localhost" and 127.0.0.1 are both this server; a different port is a different server. */
function acceptableLoopbackOrigins(listeningPort: number): string[] {
  return [`http://127.0.0.1:${listeningPort}`, `http://localhost:${listeningPort}`];
}

const BOOTSTRAP_TOKEN_PARAMETER = 'token';

export const LocalSessionUtil = {
  /** Constant-time in the contents; a length mismatch returns early, leaking only a length vkb minted itself. */
  tokensMatch(providedToken: string, expectedToken: string): boolean {
    if (providedToken.length !== expectedToken.length) return false;
    let difference = 0;
    for (let characterIndex = 0; characterIndex < providedToken.length; characterIndex++) {
      difference |= providedToken.charCodeAt(characterIndex) ^ expectedToken.charCodeAt(characterIndex);
    }
    return difference === 0;
  },

  /**
   * Every value under the name, in header order. Another loopback program can plant a same-named
   * cookie on a different `Path`, so the caller authenticates when any value matches rather than the first.
   */
  readSessionCookieValues(cookieHeader: string | null, sessionCookieName: string): string[] {
    if (cookieHeader === null) return [];
    const values: string[] = [];
    for (const cookiePair of cookieHeader.split(';')) {
      const separatorIndex = cookiePair.indexOf('=');
      if (separatorIndex < 0) continue;
      if (cookiePair.slice(0, separatorIndex).trim() !== sessionCookieName) continue;
      values.push(cookiePair.slice(separatorIndex + 1).trim());
    }
    return values;
  },

  /** `<stem>_<port>`: no two servers can hold one port, so the name is this server's alone. */
  portScopedCookieName(cookieNameStem: string, listeningPort: number): string {
    return `${cookieNameStem}_${listeningPort}`;
  },

  /**
   * `HttpOnly` and `SameSite=Strict`; no `Max-Age`, so it dies with the browser session. No `__Host-`
   * prefix, which would demand `Secure` and a certificate for 127.0.0.1.
   */
  sessionCookieHeaderValue(sessionCookieName: string, sessionToken: string): string {
    return `${sessionCookieName}=${sessionToken}; Path=/; HttpOnly; SameSite=Strict`;
  },

  bootstrapUrlFor(listeningPort: number, bootstrapToken: string, exchangePathname = '/'): string {
    return `http://127.0.0.1:${listeningPort}${exchangePathname}?${BOOTSTRAP_TOKEN_PARAMETER}=${bootstrapToken}`;
  },

  /** Offered, not accepted: the caller redirects away from any token, then checks whether it is unspent and matching. */
  bootstrapTokenOfferedIn(requestUrl: URL): string | null {
    return requestUrl.searchParams.get(BOOTSTRAP_TOKEN_PARAMETER);
  },

  /** An absent header is no proof either way; the caller decides whether that is enough. */
  originIsThisServer(declaredOrigin: string | null, listeningPort: number): boolean {
    return declaredOrigin !== null && acceptableLoopbackOrigins(listeningPort).includes(declaredOrigin);
  },

  /**
   * Turns off the cross-site form transport: a form cannot send `application/json`. Parameters such as
   * `; charset=utf-8` are accepted; `+json` suffixes are not.
   */
  declaresJsonBody(declaredContentType: string | null): boolean {
    if (declaredContentType === null) return false;
    return declaredContentType.split(';')[0]!.trim().toLowerCase() === 'application/json';
  },
} as const;
