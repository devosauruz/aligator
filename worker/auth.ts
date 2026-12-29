import { betterAuth } from "better-auth";
import { google, verifyGoogleIdToken } from "better-auth/social-providers";

export interface AuthEnv {
  DB: D1Database;
  AUTH_ORIGIN?: string;
  AUTHORIZED_EMAILS?: string;
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

const signIn = "/api/auth/sign-in/social";
const signOut = "/api/auth/sign-out";
const callback = "/api/auth/callback/google";

function error(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

function configure(env: AuthEnv) {
  const {
    DB, AUTH_ORIGIN: origin, BETTER_AUTH_SECRET: secret,
    GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret,
  } = env;
  const emails = env.AUTHORIZED_EMAILS?.toLowerCase().split(",").map(s => s.trim());
  if (!DB || !origin?.startsWith("https://") || new URL(origin).origin !== origin ||
      !secret || secret.trim().length < 32 || !clientId?.trim() || !clientSecret?.trim() ||
      !emails?.every(email => /^[^\s*@]+@[^\s*@]+$/.test(email))) return null;

  const provider = google({ clientId, clientSecret });
  const auth = betterAuth({
    appName: "Aligator",
    baseURL: origin,
    secret,
    database: DB,
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: {
      cookiePrefix: "aligator",
      useSecureCookies: true,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    rateLimit: { enabled: true, storage: "memory", window: 60, max: 12 },
    session: { expiresIn: 12 * 3600, disableSessionRefresh: true },
    account: {
      accountLinking: { enabled: false },
      storeStateStrategy: "cookie",
      storeAccountCookie: false,
      updateAccountOnSignIn: false,
    },
    socialProviders: {
      google: {
        clientId,
        clientSecret,
        disableDefaultScope: true,
        scope: ["openid", "email"],
        includeGrantedScopes: false,
        prompt: "select_account",
        async getUserInfo(tokens) {
          if (!tokens.idToken) return null;
          const verified = await verifyGoogleIdToken({ token: tokens.idToken, audience: clientId });
          return verified ? provider.getUserInfo(tokens) : null;
        },
      },
    },
    user: {
      validateUserInfo({ source, user }) {
        const profile = source.oauth?.profile;
        const email = user.email?.toLowerCase();
        // Google is authoritative for Gmail and hosted Workspace accounts.
        const authoritative = email?.endsWith("@gmail.com") || profile?.hd;
        if (source.oauth?.providerId !== "google" || !profile?.sub || profile.email_verified !== true ||
            !email || !emails.includes(email) || !authoritative) {
          return { error: "access_denied" };
        }
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async () => ({ data: { accessToken: null, refreshToken: null, idToken: null } }),
        },
      },
    },
  });
  return { origin, auth, emails };
}

export async function authenticate(request: Request, env: AuthEnv): Promise<Response | { email: string }> {
  try {
    const config = configure(env);
    if (!config) return error(503, "Sign-in is not configured.");
    const { auth, origin, emails } = config;
    const url = new URL(request.url);
    const path = url.pathname;
    const from = request.headers.get("origin");
    const requiresOrigin = request.method !== "GET" || from !== null;
    if (url.origin !== origin || (requiresOrigin && from !== origin)) {
      return error(403, "Invalid origin.");
    }

    if (path.startsWith("/api/auth/")) {
      if (path === callback && request.method === "GET") {
        const response = await auth.handler(request);
        // Keep provider error details and user-supplied query strings out of redirects.
        const location = response.headers.get("location");
        const success = location === "/" || location === origin + "/";
        const headers = new Headers();
        for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
        headers.set("location", origin + (success ? "/" : "/?auth=denied"));
        headers.set("referrer-policy", "no-referrer");
        headers.set("cache-control", "no-store");
        return new Response(null, { status: 302, headers });
      }
      if (path !== signIn && path !== signOut) return error(404, "Unknown authentication endpoint.");
      if (request.method !== "POST" || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return error(400, "Expected a JSON POST.");
      }
      // Never pass browser-supplied scopes, redirect URLs or ID tokens to the provider.
      const body = path === signIn ? { provider: "google", callbackURL: "/", disableRedirect: true } : {};
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      const response = await auth.handler(new Request(origin + path, {
        method: "POST", headers, body: JSON.stringify(body),
      }));
      if (!response.ok) return error(response.status, "Authentication request failed.");
      const result = new Response(response.body, response);
      result.headers.set("cache-control", "no-store");
      return result;
    }

    const session = await auth.api.getSession({ headers: request.headers });
    const email = session?.user.email.toLowerCase();
    if (!session?.user.emailVerified || !email || !emails.includes(email)) return error(401, "Sign in to continue.");
    return { email };
  } catch {
    return error(503, "Authentication is unavailable.");
  }
}
