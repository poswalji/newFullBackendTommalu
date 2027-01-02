const { OAuth2Client } = require('google-auth-library');
const AppError = require('./appError');
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

module.exports = async function googleIdentity(token, provider = client) {
    const audience = process.env.GOOGLE_CLIENT_ID?.trim();
    if (!audience) throw new AppError('Google login unavailable', 503);
    try {
        let profile;
        if (token.split('.').length === 3 && !token.startsWith('ya29.')) {
            const ticket = await provider.verifyIdToken({ idToken: token, audience });
            profile = ticket.getPayload();
        } else {
            const info = await provider.getTokenInfo(token);
            if ((info.aud || info.audience) !== audience || (info.azp && info.azp !== audience) ||
                !(info.expiry_date > Date.now())) throw new Error();
            const result = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000)
            });
            if (!result.ok) throw new Error();
            profile = await result.json();
            if (info.sub && profile.sub !== info.sub) throw new Error();
        }
        if (profile.email_verified !== true || !profile.email || !profile.sub) throw new Error();
        return { email: profile.email.trim().toLowerCase(), googleId: profile.sub, name: profile.name,
            authoritative: profile.email.toLowerCase().endsWith('@gmail.com') || !!profile.hd };
    } catch {
        throw new AppError('Google authentication failed', 401);
    }
};
