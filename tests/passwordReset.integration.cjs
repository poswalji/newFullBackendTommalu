// Isolated MongoDB, real user schema, no outgoing mail or production credentials.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {MongoMemoryServer} = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();

test('account recovery with hidden password field', async t => {
    const db = await MongoMemoryServer.create({instance:{args:['--nounixsocket']}});
    t.after(async()=>{await mongoose.disconnect(); await db.stop();});
    await mongoose.connect(db.getUri());
    process.env.JWT_SECRET = 'local-only-fixture';
    delete process.env.FRONTEND_URL;
    const User = require('../models/user');
    const sent = [];
    let send = async (...args)=>sent.push(args);
    const auth = proxyquire('../controllers/authController', {
        'google-auth-library':{OAuth2Client:class {}},
        '../utils/asyncHandler':fn=>fn,
        '../utils/appError':class extends Error {constructor(msg,status){super(msg);this.statusCode=status;}},
        '../utils/emailService':{sendPasswordResetEmail:(...args)=>send(...args)}
    });
    const app=express().use(express.json()).post('/forgot',auth.forgotPassword)
        .post('/reset',auth.resetPassword)
        .use((err,req,res,next)=>res.status(err.statusCode||500).json({error:err.message}));
    const email='demo@example.com';
    const user=await User.create({name:'Local test',email,password:'only-for-fixture'});
    await User.create({name:'Google test',email:'google@example.com',googleId:'demo'});
    const forgot=(address=email)=>request(app).post('/forgot').send({email:address});
    const reset=token=>request(app).post('/reset').send({token,password:'replacement-fixture'});
    const saved=()=>User.findById(user._id).select('+resetPasswordToken +resetPasswordExpires');
    await t.test('no password exposure, generic response for unknown and Google-only users',async()=>{
        assert.equal((await User.findById(user._id)).password,undefined);
        const unknown=await forgot('none@example.com').expect(200);
        const google=await forgot('google@example.com').expect(200);
        assert.deepEqual(google.body,unknown.body);
        assert.equal(sent.length,0);
        const result=await forgot('  DEMO@Example.com  ').expect(200);
        assert.deepEqual(result.body,unknown.body);
        assert.equal(sent.length,1);
    });
    await t.test('one-hour link works once and changes only the fixture password',async()=>{
        const [to,token,href]=sent[0];
        assert.equal(to,email);
        assert.equal(href,'https://tommalu.com/reset-password?token='+token);
        const row=await saved();
        assert.notEqual(row.resetPasswordToken,token);
        assert.ok(Math.abs(+row.resetPasswordExpires-Date.now()-3600000)<30000);
        await reset(token).expect(200);
        assert.equal((await saved()).resetPasswordToken,undefined);
        await reset(token).expect(400);
        const changed=await User.findById(user._id).select('+password');
        assert.ok(await changed.correctPassword('replacement-fixture'));
    });
    await t.test('failed delivery clears only its own reset request',async()=>{
        send=async()=>{throw Error('offline');};
        await forgot().expect(500);
        assert.equal((await saved()).resetPasswordToken,undefined);
        send=async()=>{
            send=async(...args)=>sent.push(args);
            await forgot().expect(200);
            throw Error('older request failed');
        };
        await forgot().expect(500);
        assert.ok((await saved()).resetPasswordToken);
        await User.updateOne({_id:user._id},{$set:{resetPasswordExpires:new Date(0)}});
        await reset(sent.at(-1)[1]).expect(400);
    });
});
