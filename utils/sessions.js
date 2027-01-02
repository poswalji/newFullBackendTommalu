const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/user');
const AppError = require('./appError');

const key = () => process.env.REFRESH_JWT_SECRET ||
    crypto.createHmac('sha256', process.env.JWT_SECRET).update('tommalu/refresh/v1').digest();
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const options = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });

function readRefresh(token) {
    try {
        const data = jwt.verify(token, key(), { algorithms: ['HS256'] });
        if (data.type === 'refresh' && data.sid && data.id) return data;
    } catch { /* Reject expired or malformed cookies. */ }
    throw new AppError('Please sign in again.', 401);
}

// Existing access tokens remain usable until expiry or a password change.
function accountFilter(data) {
    if (data.sid) return { _id: data.id, 'sessions.sid': data.sid };
    return { _id: data.id, legacyDisabled: { $ne: true } };
}

async function issue(user, res, remember = true, previous) {
    const sid = previous ? readRefresh(previous).sid : crypto.randomUUID();
    const token = jwt.sign({ id: user._id, type: 'refresh', sid, remember }, key(),
        { expiresIn: '30d', jwtid: crypto.randomUUID() });
    const filter = { _id: user._id, status: { $ne: 'suspended' }, role: { $ne: 'storeOwner' } };
    let update;
    if (previous) {
        filter.sessions = { $elemMatch: { sid, hash: digest(previous) } };
        update = { $set: { 'sessions.$.hash': digest(token) } };
    } else {
        update = { $push: { sessions: { $each: [{ sid, hash: digest(token) }], $slice: -32 } } };
    }
    const access = jwt.sign({ id: user._id, role: user.role, sid }, process.env.JWT_SECRET, { expiresIn: '30m' });
    const result = await User.updateOne(filter, update);
    if (!result.matchedCount) throw new AppError('Please sign in again.', 401);
    res.cookie('refreshToken', token, { ...options(), ...(remember ? { maxAge: 2592000000 } : {}) });
    res.set('Cache-Control', 'no-store');
    return access;
}

async function revoke(req, res) {
    res.clearCookie('refreshToken', options());
    let data;
    try { data = readRefresh(req.cookies?.refreshToken); }
    catch {
        try { data = jwt.verify(req.headers.authorization?.split(' ')[1], process.env.JWT_SECRET); }
        catch { return; }
        if (data.type || !data.sid) return;
    }
    await User.updateOne({ _id: data.id }, { $pull: { sessions: { sid: data.sid } } });
}

module.exports = { issue, readRefresh, revoke, accountFilter };
