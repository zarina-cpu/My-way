const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const OAuth2Strategy = require('passport-oauth2');
const AppleStrategy = require('passport-apple');
const GitHubStrategy = require('passport-github2').Strategy;
const VkontakteStrategy = require('passport-vkontakte').Strategy;
const https = require('https');
const { syncProviderAvatar, oauthAvatarSource } = require('./avatar');

function getBackendUrl() {
  if (process.env.BACKEND_URL) {
    return process.env.BACKEND_URL.replace(/\/$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return `http://localhost:${process.env.PORT || 5000}`;
}

function getFrontendUrl() {
  if (process.env.FRONTEND_URL) {
    return process.env.FRONTEND_URL.replace(/\/$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return 'http://localhost:3000';
}

async function fetchUserRow(pool, userId) {
  const { rows } = await pool.query(
    'SELECT id, email, avatar_url, avatar_source FROM users WHERE id = $1',
    [userId]
  );
  return rows[0];
}

async function findOrCreateOAuthUser(pool, provider, providerId, email, avatarUrl) {
  const byOAuth = await pool.query(
    'SELECT id, email, avatar_url FROM users WHERE oauth_provider = $1 AND oauth_id = $2',
    [provider, providerId]
  );
  if (byOAuth.rows.length > 0) {
    await syncProviderAvatar(pool, byOAuth.rows[0].id, provider, avatarUrl);
    return fetchUserRow(pool, byOAuth.rows[0].id);
  }

  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) {
    const byEmail = await pool.query('SELECT id, email, avatar_url FROM users WHERE email = $1', [
      normalizedEmail,
    ]);
    if (byEmail.rows.length > 0) {
      await pool.query(
        'UPDATE users SET oauth_provider = $1, oauth_id = $2 WHERE id = $3',
        [provider, providerId, byEmail.rows[0].id]
      );
      await syncProviderAvatar(pool, byEmail.rows[0].id, provider, avatarUrl);
      return fetchUserRow(pool, byEmail.rows[0].id);
    }
  }

  const fallbackEmail =
    normalizedEmail || `${provider}_${providerId}@oauth.myway.local`;
  const avatarSource = avatarUrl ? oauthAvatarSource(provider) : null;
  const inserted = await pool.query(
    `INSERT INTO users (email, password_hash, oauth_provider, oauth_id, avatar_url, avatar_source)
     VALUES ($1, NULL, $2, $3, $4, $5)
     RETURNING id, email, avatar_url, avatar_source`,
    [fallbackEmail, provider, providerId, avatarUrl || null, avatarSource]
  );
  return inserted.rows[0];
}

const MOBILE_OAUTH_SCHEME = process.env.MOBILE_OAUTH_REDIRECT || 'myway://oauth';
const OAUTH_RETURN_COOKIE = 'myway_oauth_rt';

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  String(header)
    .split(';')
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx < 0) return;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      out[key] = decodeURIComponent(val);
    });
  return out;
}

function oauthReturnTarget(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  if (cookies[OAUTH_RETURN_COOKIE] === 'app') return 'app';
  return 'web';
}

function setOAuthReturnCookie(res, returnTo) {
  const secure = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  const bits = [
    `${OAUTH_RETURN_COOKIE}=${returnTo}`,
    'Path=/',
    'Max-Age=600',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) bits.push('Secure');
  res.append('Set-Cookie', bits.join('; '));
}

function clearOAuthReturnCookie(res) {
  const secure = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  const bits = [`${OAUTH_RETURN_COOKIE}=`, 'Path=/', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
  if (secure) bits.push('Secure');
  res.append('Set-Cookie', bits.join('; '));
}

function redirectWithToken(res, signToken, user, req) {
  const token = signToken(user.id);
  const params = new URLSearchParams({
    oauth_token: token,
    email: user.email || '',
  });
  clearOAuthReturnCookie(res);
  if (oauthReturnTarget(req) === 'app') {
    return res.redirect(`${MOBILE_OAUTH_SCHEME}?${params.toString()}`);
  }
  const frontend = getFrontendUrl();
  res.redirect(`${frontend}/?${params.toString()}`);
}

function startOAuthRoute(provider) {
  return (req, res, next) => {
    const returnTo = req.query.return_to === 'app' ? 'app' : 'web';
    setOAuthReturnCookie(res, returnTo);
    const options = { session: false };
    if (provider === 'google') {
      options.scope = ['profile', 'email'];
      options.authorizationParams = { prompt: 'select_account' };
    }
    if (provider === 'github') {
      options.scope = ['user:email'];
    }
    if (provider === 'vkontakte') {
      options.scope = ['email'];
    }
    passport.authenticate(provider, options)(req, res, next);
  };
}

function oauthCallbackHandlers(provider, signToken) {
  const failureRedirect = `${getFrontendUrl()}/?oauth_error=social_login_failed`;
  return [
    passport.authenticate(provider, { session: false, failureRedirect }),
    (req, res) => redirectWithToken(res, signToken, req.user, req),
  ];
}

function fetchYandexProfile(accessToken) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'login.yandex.ru',
        path: '/info?format=json',
        method: 'GET',
        headers: { Authorization: `OAuth ${accessToken}` },
      },
      (response) => {
        let data = '';
        response.on('data', (chunk) => {
          data += chunk;
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

class YandexStrategy extends OAuth2Strategy {
  constructor(options, verify) {
    super(
      {
        authorizationURL: 'https://oauth.yandex.ru/authorize',
        tokenURL: 'https://oauth.yandex.ru/token',
        ...options,
      },
      verify
    );
    this.name = 'yandex';
  }

  userProfile(accessToken, done) {
    fetchYandexProfile(accessToken)
      .then((profile) => done(null, profile))
      .catch(done);
  }
}

function getEnabledProviders() {
  const providers = [];
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    providers.push('google');
  }
  if (process.env.YANDEX_CLIENT_ID && process.env.YANDEX_CLIENT_SECRET) {
    providers.push('yandex');
  }
  if (
    process.env.APPLE_CLIENT_ID &&
    process.env.APPLE_TEAM_ID &&
    process.env.APPLE_KEY_ID &&
    (process.env.APPLE_PRIVATE_KEY || process.env.APPLE_PRIVATE_KEY_PATH)
  ) {
    providers.push('apple');
  }
  if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
    providers.push('github');
  }
  if (process.env.VK_CLIENT_ID && process.env.VK_CLIENT_SECRET) {
    providers.push('vk');
  }
  return providers;
}

function setupOAuth(app, { pool, signToken }) {
  const backendUrl = getBackendUrl();

  app.get('/api/auth/providers', (_req, res) => {
    res.json({ providers: getEnabledProviders() });
  });

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    passport.use(
      new GoogleStrategy(
        {
          clientID: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          callbackURL: `${backendUrl}/api/auth/google/callback`,
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const email = profile.emails?.[0]?.value;
            const avatarUrl = profile.photos?.[0]?.value;
            const user = await findOrCreateOAuthUser(
              pool,
              'google',
              profile.id,
              email,
              avatarUrl
            );
            done(null, user);
          } catch (err) {
            done(err);
          }
        }
      )
    );

    app.get('/api/auth/google', startOAuthRoute('google'));
    app.get('/api/auth/google/callback', ...oauthCallbackHandlers('google', signToken));
  }

  if (process.env.YANDEX_CLIENT_ID && process.env.YANDEX_CLIENT_SECRET) {
    passport.use(
      new YandexStrategy(
        {
          clientID: process.env.YANDEX_CLIENT_ID,
          clientSecret: process.env.YANDEX_CLIENT_SECRET,
          callbackURL: `${backendUrl}/api/auth/yandex/callback`,
        },
        async (accessToken, _refreshToken, profile, done) => {
          try {
            const fullProfile = profile?.id ? profile : await fetchYandexProfile(accessToken);
            const user = await findOrCreateOAuthUser(
              pool,
              'yandex',
              String(fullProfile.id),
              fullProfile.default_email
            );
            done(null, user);
          } catch (err) {
            done(err);
          }
        }
      )
    );

    app.get('/api/auth/yandex', startOAuthRoute('yandex'));
    app.get('/api/auth/yandex/callback', ...oauthCallbackHandlers('yandex', signToken));
  }

  const applePrivateKey = process.env.APPLE_PRIVATE_KEY
    ? process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n')
    : undefined;

  if (
    process.env.APPLE_CLIENT_ID &&
    process.env.APPLE_TEAM_ID &&
    process.env.APPLE_KEY_ID &&
    (applePrivateKey || process.env.APPLE_PRIVATE_KEY_PATH)
  ) {
    passport.use(
      new AppleStrategy(
        {
          clientID: process.env.APPLE_CLIENT_ID,
          teamID: process.env.APPLE_TEAM_ID,
          keyID: process.env.APPLE_KEY_ID,
          privateKeyString: applePrivateKey,
          privateKeyLocation: process.env.APPLE_PRIVATE_KEY_PATH,
          callbackURL: `${backendUrl}/api/auth/apple/callback`,
          passReqToCallback: true,
        },
        async (_req, _accessToken, _refreshToken, _idToken, profile, done) => {
          try {
            const providerId = profile.id || profile.sub;
            const user = await findOrCreateOAuthUser(
              pool,
              'apple',
              String(providerId),
              profile.email
            );
            done(null, user);
          } catch (err) {
            done(err);
          }
        }
      )
    );

    app.get('/api/auth/apple', startOAuthRoute('apple'));
    app.post('/api/auth/apple/callback', ...oauthCallbackHandlers('apple', signToken));
  }

  if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
    passport.use(
      new GitHubStrategy(
        {
          clientID: process.env.GITHUB_CLIENT_ID,
          clientSecret: process.env.GITHUB_CLIENT_SECRET,
          callbackURL: `${backendUrl}/api/auth/github/callback`,
          scope: ['user:email'],
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const email = profile.emails?.[0]?.value;
            const user = await findOrCreateOAuthUser(
              pool,
              'github',
              String(profile.id),
              email
            );
            done(null, user);
          } catch (err) {
            done(err);
          }
        }
      )
    );

    app.get('/api/auth/github', startOAuthRoute('github'));
    app.get('/api/auth/github/callback', ...oauthCallbackHandlers('github', signToken));
  }

  if (process.env.VK_CLIENT_ID && process.env.VK_CLIENT_SECRET) {
    passport.use(
      new VkontakteStrategy(
        {
          clientID: process.env.VK_CLIENT_ID,
          clientSecret: process.env.VK_CLIENT_SECRET,
          callbackURL: `${backendUrl}/api/auth/vk/callback`,
          scope: ['email'],
          profileFields: ['email', 'first_name', 'last_name'],
          apiVersion: '5.131',
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const email = profile.emails?.[0]?.value;
            const user = await findOrCreateOAuthUser(
              pool,
              'vk',
              String(profile.id),
              email
            );
            done(null, user);
          } catch (err) {
            done(err);
          }
        }
      )
    );

    app.get('/api/auth/vk', startOAuthRoute('vkontakte'));
    app.get('/api/auth/vk/callback', ...oauthCallbackHandlers('vkontakte', signToken));
  }
}

module.exports = { setupOAuth, getEnabledProviders };
