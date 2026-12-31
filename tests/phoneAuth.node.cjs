const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function fixture() {
    const users = [];
    const env = {PHONE_OTP_ENABLED:'true'};
    const form = {phone:'9876543210',idToken:'test',name:'Test',role:'admin'};
    const claims = {firebase:{sign_in_provider:'phone'}, uid:'firebase-user', phone_number:'+91'+form.phone,
        auth_time:Math.floor(Date.now()/1000)-10};
    const User = {
        collection:{createIndex:async()=>{}},
        findOne:({$or})=>({select:async()=>users.find(u=>u.verifiedMobile===$or[0].verifiedMobile || u.phoneAuthUid===$or[1].phoneAuthUid)}),
        exists:async q=>users.some(u=>q.phone.test(u.phone) && u._id!==q._id?.$ne),
        create:async fields=>{
            if (users.some(u=>u.verifiedMobile===fields.verifiedMobile)) throw {code:11000};
            const doc={_id:'new',...fields};users.push(doc);return doc;
        },
        findOneAndUpdate:async (q,{$set})=>{
            const u=users.find(u=>u._id===q._id && (q.lastPhoneAuth ? u.lastPhoneAuth<q.lastPhoneAuth.$lt : !u.verifiedMobile));
            return u && Object.assign(u,$set);
        }
    };
    const deps={'../models/user':User,'../utils/appError':Error,'node:crypto':require('node:crypto'),
        '../utils/firebase':{getAdmin:()=>({auth:()=>({verifyIdToken:async (token,check)=>{
            if (token!=='test' || !check) throw Error();
            return claims;
        }})})}};
    const module={};
    vm.runInNewContext(fs.readFileSync(require.resolve('../services/phoneAuth'),'utf8'),{module,process:{env},require:k=>deps[k]});
    return {...module.exports,form,users,claims,env};
}

test('new phone creates one customer even on concurrent verification; verified login reuses it',async()=>{
    const {exchange,form,users,claims}=fixture();
    const results=await Promise.allSettled([exchange(form),exchange(form)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(users.length,1);
    assert.equal(users[0].role,'customer');
    await assert.rejects(exchange(form),/already used/);
    claims.auth_time++;
    assert.equal(await exchange(form),users[0]);
    assert.equal(users.length,1);
});
test('untrusted, mismatched, non-phone and stale claims do not create a user',async()=>{
    const {exchange,form,users,claims}=fixture();
    await assert.rejects(exchange({...form,idToken:'invalid'}));
    await assert.rejects(exchange({...form,phone:'9876543211'}));
    claims.firebase.sign_in_provider='google.com';
    await assert.rejects(exchange(form));
    claims.firebase.sign_in_provider='phone';claims.auth_time-=301;
    await assert.rejects(exchange(form));assert.equal(users.length,0);
});
test('existing profiles require account proof, cannot be merged or escalated',async()=>{
    const {exchange,form,users,claims}=fixture();
    const owner={_id:'old',phone:'+91 98765-43210',role:'customer'};
    users.push(owner);
    await assert.rejects(exchange(form),/already on a profile/);
    await assert.rejects(exchange(form,{role:'admin'}));
    await assert.rejects(exchange(form,{role:'customer',_id:'someone-else'}));
    assert.equal(await exchange(form,owner),owner);
    owner.status='suspended';claims.auth_time++;
    await assert.rejects(exchange(form));
    assert.equal(users.length,1);
});
test('checkout gate enforces verified number only when SMS provider is active',async()=>{
    const {requireVerifiedCheckout:check,form,env,exchange}=fixture();
    const u={role:'customer',verifiedMobile:form.phone};
    assert.throws(()=>check(null,form.phone));
    assert.throws(()=>check(u,'9876543211'));
    check(u,form.phone);
    env.PHONE_OTP_ENABLED='false';
    check(null,form.phone);
    await assert.rejects(exchange(form),/not enabled/);
});
