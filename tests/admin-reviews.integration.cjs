// Run with the isolated dependencies listed in checkout.integration.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/user');
const Store = require('../models/store');
const Review = require('../models/review');
const Order = require('../models/orderSchema');

test('admin inbox and private replies', async t => {
  process.env.JWT_SECRET = require('node:crypto').randomUUID();
  const db = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket','--wiredTigerCacheSizeGB','0.25'] } });
  t.after(async () => { await mongoose.disconnect(); await db.stop(); });
  await mongoose.connect(db.getUri());
  const pushes = [], events = [];
  const firebase = require('../utils/firebase');
  t.mock.method(firebase,'sendUserPushNotification',async (...args)=>{ pushes.push(args); });
  t.mock.method(firebase,'emitToUser',async (...args)=>{ events.push(args); });
  const app = express();
  app.use(express.json());
  app.use('/reviews', require('../routes/reviewRoutes'));
  app.use('/notifications', require('../routes/notificationRoutes'));
  app.use((e,req,res,next) => res.status(e.statusCode || 500).json({message:e.message}));
  const account = async (role, name) => {
    const {insertedId:id} = await User.collection.insertOne({name,role,status:'active',email:name+'@example.com'});
    return {id, token:'Bearer '+jwt.sign({id},process.env.JWT_SECRET,{expiresIn:180})};
  };
  const admin = await account('admin','Admin');
  const author = await account('customer','Riya');
  const other = await account('customer','Other');
  const { insertedId:storeId } = await Store.collection.insertOne({storeName:'Tommalu'});
  const add = async (storeRating, status='active') => {
    const { insertedId:orderId } = await Order.collection.insertOne({
      userId:author.id,storeId,orderNumber:'TM-021',metadata:{isHomemade:true},status:'Delivered'
    });
    return Review.create({orderId,userId:author.id,storeId,storeRating,status});
  };
  const low = await add(2);
  await add(5);
  const hidden = await add(1,'hidden');
  const list = (filters={},user=admin) => request(app).get('/reviews/admin/all').query(filters).set('Authorization',user.token);
  const reply = (body,user=admin,id=low._id) => request(app).put('/reviews/admin/'+id+'/reply').set('Authorization',user.token).send(body);
  const mine = user => request(app).get('/reviews/customer/my-reviews').set('Authorization',user.token);
  await t.test('authenticated admin only, all statuses and ratings, stable pagination',async()=>{
    await request(app).get('/reviews/admin/all').expect(401);
    await list({},author).expect(403);
    await reply({text:'No'},author).expect(403);
    const all=(await list({limit:1}).expect(200)).body;
    assert.equal(all.total,3);
    assert.equal(all.pagination.totalPages,3);
    assert.deepEqual(all.summary,{active:2,average:3.5,pending:2});
    const [row]=(await list({rating:2,reply:'pending'})).body.data;
    assert.equal(row.userId.name,'Riya');
    assert.equal(row.userId.email,undefined);
    assert.equal(row.orderId.orderNumber,'TM-021');
    await list({rating:6}).expect(400);
    await list({reply:'bad'}).expect(400);
    assert.equal((await list({page:2,limit:1})).body.data.length,1);
  });
  await t.test('reject invalid replies and duplicate or stale writes',async()=>{
    for (const text of ['  ',42,'x'.repeat(501)]) await reply({text}).expect(400);
    await reply({text:'Hello'},admin,hidden._id).expect(404);
    const results = await Promise.all([reply({text:'First'}),reply({text:'Second'})]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const previousReplyAt=results.find(r=>r.status===200).body.data.repliedAt;
    await reply({text:'  Updated reply  ',previousReplyAt}).expect(200);
    await reply({text:'Stale edit',previousReplyAt}).expect(409);
    const replied=(await list({reply:'replied'})).body;
    assert.equal(replied.total,1);
    assert.equal(replied.data[0].adminReply.text,'Updated reply');
    assert.equal(replied.summary.pending,1);
    assert.equal((await list({reply:'pending'})).body.total,1);
  });
  await t.test('reply reaches its author only, score stays unchanged',async()=>{
    const row=(await mine(author)).body.data.find(r=>r._id===String(low._id));
    assert.equal(row.adminReply.text,'Updated reply');
    assert.equal(row.adminReply.repliedBy,undefined);
    assert.equal(row.storeRating,2);
    assert.equal((await mine(other)).body.total,0);
    for (const path of ['/reviews/homepage','/reviews/store/'+storeId]) {
      const res=await request(app).get(path).expect(200);
      assert.doesNotMatch(res.text,/adminReply|Updated reply/);
    }
    const helpful=await request(app).post('/reviews/'+low._id+'/helpful').set('Authorization',other.token).expect(200);
    assert.doesNotMatch(helpful.text,/Updated reply/);
  });
  await t.test('one private deep link per successful submission or first reply, no duplicates on edits',async()=>{
    const inbox=async user=>(await request(app).get('/notifications').set('Authorization',user.token).expect(200)).body;
    const notices=await inbox(author);
    assert.equal(notices.unreadCount,1);
    assert.equal(notices.data[0].type,'review_replied');
    const notice=notices.data[0];
    assert.equal(notice.metadata.url,'/customer/reviews?reviewId='+low._id+'&notice='+notice._id);
    assert.equal((await inbox(other)).total,0);
    assert.equal(pushes.length,1);
    assert.equal(pushes[0][0],String(author.id));
    assert.equal(pushes[0][3].url,notice.metadata.url);
    const query={reviewId:String(low._id)};
    assert.equal((await mine(author).query(query)).body.data[0].adminReply.text,'Updated reply');
    assert.equal((await mine(other).query(query)).body.total,0);
    await mine(author).query({reviewId:'invalid'}).expect(400);
    await request(app).put('/notifications/'+notice._id+'/read').set('Authorization',other.token).expect(404);
    await request(app).put('/notifications/'+notice._id+'/read').set('Authorization',author.token).expect(200);
    assert.equal((await inbox(author)).unreadCount,0);
    const muted=await account('admin','Muted');
    await User.updateOne({_id:muted.id},{$set:{'notificationSettings.push':false}});
    const suspended=await account('admin','Suspended');
    await User.updateOne({_id:suspended.id},{$set:{status:'suspended'}});
    const {insertedId:orderId}=await Order.collection.insertOne({userId:author.id,storeId,status:'Delivered',items:[]});
    const submit=()=>request(app).post('/reviews').set('Authorization',author.token).send({orderId,storeRating:4,storeComment:'Sensitive feedback'});
    const created=(await submit().expect(201)).body.data;
    await submit().expect(400);
    const admins=await inbox(admin);
    assert.equal(admins.total,1);
    const adminNotice=admins.data[0];
    assert.equal(adminNotice.metadata.url,'/admin/reviews?reviewId='+created._id+'&notice='+adminNotice._id);
    assert.equal(adminNotice.type,'review_created');
    assert.equal((await inbox(muted)).total,1);
    assert.equal(events.length,3);
    assert.equal(pushes.length,2);
    assert.equal(pushes[1][0],String(admin.id));
    assert.equal(pushes[1][3].url,adminNotice.metadata.url);
    assert.doesNotMatch(JSON.stringify({events,pushes}),/Sensitive feedback|Updated reply|First|Second|@example/);
    await add(2);
    const selected=(await list({reviewId:created._id,limit:1})).body;
    assert.equal(selected.total,1);
    assert.equal(selected.data[0]._id,created._id);
    await list({reviewId:'invalid'}).expect(400);
  });
});
