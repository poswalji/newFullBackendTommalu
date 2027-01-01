const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {MongoMemoryServer} = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

test('private rider profile and admin edits',async t=>{
  process.env.JWT_SECRET=require('crypto').randomUUID();
  const db=await MongoMemoryServer.create({instance:{args:['--nounixsocket']}});
  t.after(async()=>{await mongoose.disconnect();await db.stop()});
  await mongoose.connect(db.getUri());
  const app=express().use(express.json()).use('/riders',require('../routes/deliveryBoyRoutes'))
    .use((e,req,res,next)=>res.status(e.statusCode||500).json({message:e.message}));
  const Rider=require('../models/deliveryBoy');
  const admin=new mongoose.Types.ObjectId();
  await require('../models/user').collection.insertOne({_id:admin,role:'admin',email:'qa@example.test'});
  const auth='Bearer '+jwt.sign({id:admin},process.env.JWT_SECRET);
  const credentials={phone:'9000000001',password:'only-fixture'};
  const fields={monthlySalary:7000.50,shift:'Dinner',joiningDate:'2026-12-01',employmentStatus:'Active'};
  const created=await request(app).post('/riders').set('Authorization',auth).send({name:'Fixture',...credentials,...fields}).expect(201);
  const id=created.body.data._id;
  const login=()=>request(app).post('/riders/login').send(credentials);
  const session=await login().expect(200);
  const token='Bearer '+session.body.token;
  const read=()=>request(app).get('/riders/me?id='+admin).set('Authorization',token);
  const edit=body=>request(app).put('/riders/'+id).set('Authorization',auth).send(body);
  assert.equal(session.body.data.user.monthlySalary,undefined);
  assert.equal((await Rider.findById(id).lean()).monthlySalary,undefined);
  await request(app).get('/riders/me').expect(401);
  await request(app).get('/riders/me').set('Authorization',auth).expect(403);
  await request(app).put('/riders/'+id).set('Authorization',token).send({monthlySalary:1}).expect(401);
  const me=await read().expect(200);
  assert.equal(me.body.data._id,id);
  assert.equal(me.body.data.password,undefined);
  for(const [k,v] of Object.entries(fields))assert.equal(me.body.data[k],v);
  for(const bad of [{monthlySalary:-1},{monthlySalary:1.111},{joiningDate:'2026-02-29'},{shift:'other'},{employmentStatus:'bad'}])
    await edit(bad).expect(400);
  await edit({name:'Ravi',monthlySalary:8000,shift:'Both'}).expect(200);
  assert.equal((await read()).body.data.monthlySalary,8000);
  for(const employmentStatus of ['On leave','Left','Inactive']){
    await edit({employmentStatus}).expect(200);
    await read().expect(401);
    await login().expect(401);
  }
  await edit({isActive:true,monthlySalary:null}).expect(200);
  await login().expect(200);
  assert.equal((await read()).body.data.monthlySalary,null);
});
