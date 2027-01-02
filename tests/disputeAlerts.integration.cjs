const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {MongoMemoryServer} = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

test('ticket alerts are scoped, open the right dispute and never expose the message',async t=>{
 process.env.JWT_SECRET=require('crypto').randomUUID();
 const db=await MongoMemoryServer.create({instance:{args:['--nounixsocket']}});
 t.after(async()=>{await mongoose.disconnect();await db.stop()});
 await mongoose.connect(db.getUri());
 const fb=require('../utils/firebase'), pushes=[], events=[];
 fb.emitToUser=async(...args)=>events.push(args);
 fb.sendUserPushNotification=async(...args)=>pushes.push(args);
 const app=express().use(express.json()).use('/admin',require('../routes/adminRoutes'))
 .use('/disputes',require('../routes/disputeRoutes'))
 .use((e,req,res,next)=>res.status(e.statusCode||500).json({message:e.message}));
 const ids=Array.from({length:5},()=>new mongoose.Types.ObjectId());
 const [admin,userId,other,orderId,storeId]=ids;
 const User=require('../models/user'), Notice=require('../models/notificationSchema');
 await User.collection.insertMany([admin,userId,other].map((_id,i)=>({_id,role:i?'customer':'admin',email:i+'@example.test'})));
 await require('../models/store').collection.insertOne({_id:storeId,storeName:'Test'});
 await require('../models/orderSchema').collection.insertOne({_id:orderId,storeId,userId,status:'Delivered'});
 const auth=id=>'Bearer '+jwt.sign({id},process.env.JWT_SECRET);
 const post=(path,id,data)=>request(app).post(path).set('Authorization',auth(id)).send(data);
 const ticket=(await post('/disputes',userId,{orderId,type:'quality_issue',title:'Food',description:'private'}).expect(201)).body.data;
 const url='/admin/disputes/'+ticket._id;
 await post(url+'/reply',other,{reply:'hello'}).expect(403);
 await post(url+'/reply',admin,{reply:' '}).expect(400);
 await post(url+'/reply',admin,{reply:'private answer'}).expect(200);
 await request(app).get('/disputes/'+ticket._id).set('Authorization',auth(other)).expect(403);
 const read=await request(app).get('/disputes/'+ticket._id).set('Authorization',auth(userId)).expect(200);
 assert.equal(read.body.data.timeline.at(-1).notes,'private answer');
 assert.equal(read.body.data.status,'open');
 await post(url+'/resolve',admin,{action:'other',notes:'fixed'}).expect(200);
 await post(url+'/resolve',admin,{action:'other',notes:'fixed'}).expect(409);
 await post(url+'/reply',admin,{reply:'late'}).expect(409);
 assert.equal(await Notice.countDocuments(),3);
 assert.equal(events.length,3);
 assert.deepEqual(pushes.map(p=>p[0]),[admin,userId,userId].map(String));
 assert.deepEqual(pushes.map(p=>p[3].type),['dispute_created','dispute_replied','dispute_resolved']);
 assert(!JSON.stringify(pushes).includes('private'));
 for(const [recipient,,,data] of pushes){
   const n=await Notice.findById(data.notificationId);
   assert.equal(String(n.userId),recipient);
   assert.equal(data.url,(recipient===String(admin)?'/admin':'/customer')+'/disputes/'+ticket._id+'?notice='+n.id);
 }
});
