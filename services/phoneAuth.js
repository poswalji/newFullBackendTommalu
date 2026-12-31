const User = require('../models/user');
const AppError = require('../utils/appError');
const { getAdmin } = require('../utils/firebase');
const crypto = require('node:crypto');

// Enable only after the production SMS provider, region and domain are ready.
function enabled() { return process.env.PHONE_OTP_ENABLED === 'true'; }

function requireVerifiedCheckout(user, phone) {
    if (!enabled() || (user && user.role !== 'customer')) return;
    if (!user?.verifiedMobile || typeof phone !== 'string' || user.verifiedMobile !== phone.trim())
        throw new AppError('Verify your mobile number before placing the order.', 403);
}

let indexes;
async function ensureIndexes() {
    if (!indexes) indexes = Promise.all(['verifiedMobile','phoneAuthUid'].map(field =>
        User.collection.createIndex({[field]:1}, {unique:true, sparse:true})
    )).catch(error => { indexes = undefined; throw error; });
    return indexes;
}

async function exchange({idToken, phone, name}, current) {
    if (!enabled()) throw new AppError('Phone sign-in is not enabled yet.', 503);
    if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone) ||
        typeof idToken !== 'string' || !idToken || idToken.length > 8192)
        throw new AppError('Check your mobile number and verification code.', 400);
    let claims;
    try {
        claims = await getAdmin().auth().verifyIdToken(idToken, true);
    } catch {
        throw new AppError('Could not verify this code. Request a new OTP.', 403);
    }
    const age = Date.now()/1000 - claims.auth_time;
    if (claims.firebase?.sign_in_provider !== 'phone' || !claims.uid ||
        claims.phone_number !== '+91' + phone || !Number.isInteger(claims.auth_time) ||
        age < -30 || age > 300)
        throw new AppError('Phone verification expired or does not match. Request a new OTP.', 403);
    if (current && (current.role !== 'customer' || current.status === 'suspended'))
        throw new AppError('Use a customer account.', 403);
    await ensureIndexes();
    const identity = {verifiedMobile:phone, phoneAuthUid:claims.uid};
    const bound = await User.findOne({$or:[{verifiedMobile:phone},{phoneAuthUid:claims.uid}]}).select('+phoneAuthUid');
    const conflict = () => new AppError('This mobile cannot be linked here. Use your original sign-in or contact support.',409);
    if (bound && (bound.role !== 'customer' || bound.status === 'suspended' ||
        bound.phoneAuthUid !== claims.uid || bound.verifiedMobile !== phone ||
        (current && String(current._id) !== String(bound._id)))) throw conflict();
    const update = { ...identity, phone, lastPhoneAuth:claims.auth_time };
    try {
        if (bound) {
            const customer = await User.findOneAndUpdate({
                _id:bound._id, ...identity, role:'customer', status:{$ne:'suspended'},
                lastPhoneAuth:{$lt:claims.auth_time}
            }, {$set:update}, {new:true,runValidators:true});
            if (!customer) throw new AppError('OTP already used. Request a new one.',409);
            return customer;
        }

        // A legacy delivery phone alone cannot authorise access to an account.
        const gap = '[ ()-]*';
        const legacy = new RegExp('^ *(?:[+]?91'+gap+'|0)?'+phone.split('').join(gap)+' *$');
        const match = await User.exists({phone:legacy, ...(current ? {_id:{$ne:current._id}} : {})});
        if (match) throw new AppError('This number is already on a profile. Sign in with email or Google first to link it.',409);
        if (current) {
            const linked = await User.findOneAndUpdate({
                _id:current._id, role:'customer', status:{$ne:'suspended'},
                verifiedMobile:{$exists:false},phoneAuthUid:{$exists:false}
            }, {$set:update}, {new:true,runValidators:true});
            if (!linked) throw conflict();
            return linked;
        }
        // Retain the existing unique email index. This internal address is never a login or mail destination.
        return await User.create({...update, role:'customer',
            name:(typeof name === 'string' && name.trim().slice(0,80)) || 'Tommalu Customer',
            email:'phone-'+crypto.randomUUID()+'@accounts.invalid',
            notificationSettings:{email:false,push:true,sms:false}});
    } catch (err) {
        if (err.code === 11000) throw conflict();
        throw err;
    }
}
module.exports = {enabled, requireVerifiedCheckout, exchange};
