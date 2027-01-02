const assert = require('node:assert/strict');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.GOOGLE_CLIENT_ID = 'local-test';
const User = require('../models/user');
const sessions = require('../utils/sessions');
const verify = require('../utils/googleIdentity');

test('Google checks audience, identity and email verification', async () => {
  const claims = { sub:'123', email:'User@gmail.com', email_verified:true };
  const provider = {
    async verifyIdToken({audience}) {
      assert.equal(audience, 'local-test');
      return {getPayload: () => claims};
    },
    async getTokenInfo() {return {aud:'local-test',expiry_date:Date.now()+60000,sub:'123'};}
  };
  assert.equal((await verify('a.b.c',provider)).email,'user@gmail.com');
  claims.email_verified = false;
  await assert.rejects(verify('a.b.c',provider));
  claims.email_verified = true;
  const oldFetch = global.fetch;
  try {
    global.fetch = async () => ({ok:true,json:async () => claims});
    assert.equal((await verify('opaque',provider)).googleId,'123');
    provider.getTokenInfo = async () => ({aud:'other',expiry_date:Date.now()+60000});
    await assert.rejects(verify('opaque',provider));
  } finally {global.fetch = oldFetch;}
});

test('Session cookies, JWT lifetime, atomic rotation and logout', async t => {
  const user = new User({email:'test@example.org', name:'Example',googleId:'abc'});
  await user.validate();
  let saved, cookie, opts;
  t.mock.method(User.collection,'updateOne', async (filter,update) => {
    if (update.$push) saved=update.$push.sessions.$each[0];
    else if (update.$pull) {
      assert.equal(update.$pull.sessions.sid,saved.sid);
      saved=null;
    } else {
      if (saved?.hash !== filter.sessions.$elemMatch.hash) return {matchedCount:0};
      saved.hash=update.$set['sessions.$.hash'];
    }
    return {matchedCount:1};
  });
  const res={cookie(n,v,o){cookie=v;opts=o;},set(){},clearCookie(){}};
  const first=await sessions.issue(user,res,false);
  assert.equal(opts.httpOnly,true);
  assert.equal(opts.maxAge,undefined);
  const data=jwt.verify(first,process.env.JWT_SECRET);
  assert.equal(data.exp-data.iat,1800);
  assert.equal(sessions.accountFilter(data)['sessions.sid'],saved.sid);
  const old=cookie;
  assert.equal(sessions.readRefresh(old).sid,data.sid);
  assert.throws(()=>sessions.readRefresh(first));
  await sessions.issue(user,res,false,old);
  assert.notEqual(cookie,old);
  await assert.rejects(sessions.issue(user,res,false,old));
  await sessions.revoke({cookies:{refreshToken:cookie}},res);
  assert.equal(saved,null);
});
